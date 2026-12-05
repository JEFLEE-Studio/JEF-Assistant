"""Local-only audio transcription bridge. stdin config, stdout JSON lines."""
import json
import math
import os
import sys
import wave
from pathlib import Path

os.environ["OMP_NUM_THREADS"] = "2"
os.environ["OPENBLAS_NUM_THREADS"] = "2"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
sys.stdout.reconfigure(encoding="utf-8")
PROJECT = Path(__file__).resolve().parent.parent
CACHE = PROJECT / ".meeting-models"

def diarization_files():
    return (CACHE / "diarization" / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx", CACHE / "diarization" / "embedding.onnx")

def identify_turns(audio, num_speakers=0):
    import sherpa_onnx
    from faster_whisper.audio import decode_audio
    segmentation, embedding = diarization_files()
    if not segmentation.is_file() or not embedding.is_file():
        raise BridgeError("DIARIZATION_MISSING")
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(segmentation)), num_threads=2),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(embedding), num_threads=2),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=num_speakers if num_speakers else -1, threshold=0.5),
        min_duration_on=0.3, min_duration_off=0.5)
    if not config.validate():
        raise BridgeError("DIARIZATION_MISSING")
    sd = sherpa_onnx.OfflineSpeakerDiarization(config)
    import av
    with av.open(str(audio), mode='r') as probe:
        if probe.duration and probe.duration / av.time_base > 4 * 3600:
            raise BridgeError('DIARIZATION_DURATION')
    samples = decode_audio(str(audio), sampling_rate=sd.sample_rate)
    if len(samples) / sd.sample_rate > 4 * 3600:
        raise BridgeError("DIARIZATION_DURATION")
    def progress(done, total):
        emit({"type":"progress", "progress": 3 + round(32 * done / max(total, 1))})
        return 0
    return [{"start":float(r.start), "end":float(r.end), "speaker":"speaker_"+str(r.speaker)} for r in sd.process(samples, callback=progress).sort_by_start_time()]

def assign_speaker(start, end, turns):
    overlap = {}
    for turn in turns:
        if turn['start'] > end: break
        length = max(0, min(end, turn['end']) - max(start, turn['start']))
        if length: overlap[turn['speaker']] = overlap.get(turn['speaker'], 0) + length
    ranked = sorted(overlap.items(), key=lambda row: row[1], reverse=True)
    return (ranked[0][0] if ranked else "", len(ranked) > 1 and ranked[1][1] > max(0.05, (end-start)*0.35))

def split_cloud_audio(audio, audio_root, work_root):
    import av
    root = Path(work_root).resolve()
    allowed = audio_root.parent / 'tmp'
    if not root.is_relative_to(allowed) or root == allowed:
        raise BridgeError('INVALID_CONFIG')
    root.mkdir(parents=True, exist_ok=True)
    chunks, writer, samples_written, total, index = [], None, 0, 0, 0
    max_samples = 600 * 16000
    resampler = av.AudioResampler(format='s16', layout='mono', rate=16000)
    def consume(frame):
        nonlocal writer, samples_written, total, index
        data = frame.to_ndarray().tobytes()
        while data:
            if writer is None:
                name = 'part-%04d.wav' % index
                writer = wave.open(str(root/name), 'wb'); writer.setnchannels(1); writer.setsampwidth(2); writer.setframerate(16000)
                chunks.append({'file':name,'offset':total/16000,'durationSeconds':0}); index += 1
            take = min(len(data), (max_samples-samples_written)*2)
            writer.writeframesraw(data[:take]); data=data[take:]; samples_written+=take//2; total+=take//2
            chunks[-1]['durationSeconds']=samples_written/16000
            if total/16000 > 86400: raise BridgeError('INVALID_AUDIO')
            if samples_written == max_samples:
                writer.close();writer=None;samples_written=0
                emit({'type':'progress','progress':min(20,index)})
    try:
        with av.open(str(audio),mode='r',metadata_errors='ignore') as source:
            for frame in source.decode(audio=0):
                for converted in resampler.resample(frame): consume(converted)
            for converted in resampler.resample(None): consume(converted)
    finally:
        if writer: writer.close()
    if not chunks: raise BridgeError('INVALID_AUDIO')
    emit({'type':'result','chunks':chunks,'durationSeconds':total/16000})

def convert_audio(audio, audio_root, work_root, output_format):
    import av
    codecs={'wav':('wav','pcm_s16le'),'mp3':('mp3','libmp3lame'),'m4a':('mp4','aac'),'flac':('flac','flac'),'ogg':('ogg','libvorbis')}
    if output_format not in codecs: raise BridgeError('INVALID_CONFIG')
    root=Path(work_root).resolve()
    if not root.is_relative_to(audio_root.parent/'tmp') or root==audio_root.parent/'tmp': raise BridgeError('INVALID_CONFIG')
    root.mkdir(parents=True,exist_ok=True)
    output=root/('recording.'+output_format)
    container_format,codec=codecs[output_format]
    with av.open(str(audio),mode='r',metadata_errors='ignore') as source, av.open(str(output),mode='w',format=container_format) as target:
        track=source.streams.audio[0]
        rate=48000 if output_format=='ogg' else (track.codec_context.sample_rate or 48000)
        if rate not in (16000,22050,24000,32000,44100,48000): rate=48000
        stream=target.add_stream(codec,rate=rate)
        stream.codec_context.thread_count=2
        layout='mono' if track.codec_context.channels==1 else 'stereo'
        stream.layout=layout
        if output_format in ('mp3','m4a','ogg'): stream.bit_rate=128000
        resampler=av.AudioResampler(format=stream.codec_context.format.name,layout=layout,rate=rate)
        pts=0
        for frame in source.decode(audio=0):
            frame.pts=None
            for converted in resampler.resample(frame):
                converted.pts=pts;pts+=converted.samples
                for packet in stream.encode(converted): target.mux(packet)
        for converted in resampler.resample(None):
            converted.pts=pts;pts+=converted.samples
            for packet in stream.encode(converted): target.mux(packet)
        for packet in stream.encode(None): target.mux(packet)
    emit({'type':'result','file':output.name})

def remux_playback(audio, audio_root, work_root):
    import av
    root=Path(work_root).resolve()
    if not root.is_relative_to(audio_root.parent/'tmp') or root==audio_root.parent/'tmp': raise BridgeError('INVALID_CONFIG')
    root.mkdir(parents=True,exist_ok=True)
    output=root/'seekable.webm'
    with av.open(str(audio),mode='r') as source, av.open(str(output),mode='w',format='webm') as target:
        original=source.streams.audio[0]
        track=target.add_stream_from_template(original)
        from fractions import Fraction
        elapsed=Fraction(0)
        for packet in source.demux(original):
            if packet.dts is None: continue
            span=packet.duration*packet.time_base
            if span<=0: raise BridgeError('INVALID_AUDIO')
            packet.pts=packet.dts=round(elapsed/packet.time_base)
            elapsed+=span
            packet.stream=track
            target.mux(packet)
    emit({'type':'result','file':output.name})

def import_document(config):
    filename=Path(config.get('audioPath','')).resolve(strict=True)
    allowed=Path(config.get('audioRoot','')).resolve(strict=True).parent/'tmp'
    if not filename.is_relative_to(allowed) or not filename.is_file() or filename.stat().st_size>6*1024*1024: raise BridgeError('INVALID_CONFIG')
    if config.get('format')=='pdf':
        sys.path.insert(0,str(PROJECT/'vendor/document-runtime'))
        import fitz
        with fitz.open(filename) as doc:
            if doc.needs_pass or len(doc)>300: raise BridgeError('IMPORT_DOCUMENT')
            text='\n'.join(page.get_text() for page in doc)
    elif config.get('format')=='docx':
        import zipfile
        import xml.etree.ElementTree as ET
        with zipfile.ZipFile(filename) as archive:
            info=archive.getinfo('word/document.xml')
            if info.file_size>8*1024*1024: raise BridgeError('IMPORT_DOCUMENT')
            root=ET.fromstring(archive.read(info))
            text='\n'.join(''.join(p.itertext()) for p in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'))
    else: raise BridgeError('INVALID_CONFIG')
    if not text.strip() or len(text)>100000: raise BridgeError('IMPORT_DOCUMENT')
    emit({'type':'result','text':text})


class BridgeError(Exception):
    def __init__(self, code):
        self.code = code


def emit(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), flush=True)


def local_model():
    try:
        from faster_whisper.utils import download_model
    except ImportError:
        raise BridgeError("RUNTIME_MISSING")
    for candidate in (CACHE, CACHE / "small", CACHE / "faster-whisper-small"):
        if (candidate / "model.bin").is_file() and (candidate / "config.json").is_file():
            return str(candidate)
    try:
        return download_model("small", cache_dir=str(CACHE), local_files_only=True)
    except Exception:
        raise BridgeError("MODEL_MISSING")


def main():
    raw = sys.stdin.buffer.read(16385)
    if len(raw) > 16384:
        raise BridgeError("INVALID_CONFIG")
    config = json.loads(raw.decode("utf-8"))
    action = config.get("action")
    if action not in ("check", "setup", "transcribe", "prepare-cloud", "diarize", "convert-audio", "remux-playback", "import-document"):
        raise BridgeError("INVALID_CONFIG")
    if action=='import-document':
        import_document(config)
        return
    if action in ('check', 'setup'):
        model_path = local_model()
        emit({"type": "ready", "ready": True, "diarizationReady": all(p.is_file() for p in diarization_files())})
        return
    audio_root = Path(config.get("audioRoot", "")).resolve(strict=True)
    audio = Path(config.get("audioPath", "")).resolve(strict=True)
    if not audio.is_relative_to(audio_root) or not audio.is_file():
        raise BridgeError("INVALID_AUDIO")
    if action == 'prepare-cloud':
        split_cloud_audio(audio, audio_root, config.get('workRoot',''))
        return
    if action == 'convert-audio':
        convert_audio(audio,audio_root,config.get('workRoot',''),config.get('format'))
        return
    if action == 'remux-playback':
        remux_playback(audio,audio_root,config.get('workRoot',''))
        return
    if action == 'diarize':
        emit({'type':'result','turns':identify_turns(audio, config.get('numSpeakers',0))})
        return
    model_path = local_model()
    language = config.get("language", "zh")
    if language not in ("zh", "en", "auto"):
        raise BridgeError("INVALID_CONFIG")
    emit({"type": "progress", "progress": 2})
    diarize = config.get('diarize', False) is True
    turns = identify_turns(audio, config.get('numSpeakers',0)) if diarize else []
    from faster_whisper import WhisperModel
    model = WhisperModel(model_path, device="cpu", compute_type="int8", cpu_threads=2, num_workers=1, local_files_only=True)
    emit({"type": "progress", "progress": 40 if diarize else 5})
    segments, info = model.transcribe(str(audio), language=None if language == "auto" else language, beam_size=3, vad_filter=True, word_timestamps=diarize)
    duration = float(info.duration)
    if not math.isfinite(duration) or duration < 0 or duration > 86400:
        raise BridgeError("INVALID_AUDIO")
    rows = []
    length = 0
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        length += len(text) + 1
        if length > 100000 or len(rows) >= 20000:
            raise BridgeError("TRANSCRIPT_LIMIT")
        units = segment.words if diarize and segment.words else [segment]
        for unit in units:
            word = getattr(unit,'word',getattr(unit,'text','')).strip()
            if not word: continue
            speaker, overlap = assign_speaker(float(unit.start),float(unit.end),turns) if diarize else ('',False)
            if rows and diarize and rows[-1].get('speaker','')==speaker and float(unit.start)-rows[-1]['end']<1.5 and len(rows[-1]['text'])+len(word)<9000:
                rows[-1]['text'] += (' ' if language == 'en' or (rows[-1]['text'][-1:].isascii() and word[:1].isascii() and word[:1].isalnum()) else '') + word
                rows[-1]['end'] = round(float(unit.end),3)
                rows[-1]['overlap'] = rows[-1].get('overlap',False) or overlap
            else:
                rows.append({'start':round(float(unit.start),3),'end':round(float(unit.end),3),'text':word,**({'speaker':speaker,'overlap':overlap} if diarize else {})})
        emit({"type": "progress", "progress": min(95, (40 if diarize else 5) + round((55 if diarize else 90) * float(segment.end) / max(duration, 1)))})
    emit({"type": "result", "transcript": "\n".join(row["text"] for row in rows), "segments": rows, "durationSeconds": round(duration, 3), 'diarization': {'enabled':diarize,'engine':'sherpa-onnx' if diarize else '', 'speakerCount':len(set(r.get('speaker') for r in rows if r.get('speaker')))}})


try:
    main()
except BridgeError as error:
    emit({"type": "error", "code": error.code})
    sys.exit(1)
except (FileNotFoundError, ValueError, KeyError, TypeError, json.JSONDecodeError):
    emit({"type": "error", "code": "INVALID_AUDIO"})
    sys.exit(1)
except Exception:
    # Native decoder and model exceptions may include file paths or fragments
    # of private data. Do not emit their messages or a traceback.
    emit({"type": "error", "code": "TRANSCRIPTION_FAILED"})
    sys.exit(1)
