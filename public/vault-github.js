export function githubRepository(value) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.origin !== 'https://github.com' || url.username || url.password) return '';
  const repository = /^\/([a-z0-9-]+)\/([a-z0-9_.-]+)(?:\/|$)/i.exec(url.pathname);
  if (!repository) return '';
  const [, owner, name] = repository;
  const slug = name.replace(/\.git$/i, '');
  return slug && slug !== '.' && slug !== '..' ? `https://github.com/${owner}/${slug}` : '';
}

function introduction(readme) {
  return readme.slice(0, 40000)
    .replace(/<!--[^]*?-->/g, '')
    .replace(/^\s*(?:\x60{3,}|~{3,})[^\n]*\n[^]*?^\s*(?:\x60{3,}|~{3,})[^\n]*/gm, '')
    .split(/\r?\n/)
    .filter(line => !/^\s*(?:#|<|!?\[!?\[|!\[|\||`|https?:\/\/|[-=]{3,}\s*$)/i.test(line))
    .map(line => line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '').replace(/^\s*[-*>]\s+/, '').replace(/[*_`]/g, '').trim())
    .filter(line => line.length >= 16 && /\p{L}/u.test(line));
}

export async function githubIntroduction(value, fetcher = fetch) {
  const url = githubRepository(value);
  if (!url) throw Error('请先填写有效的 GitHub 仓库链接');
  const api = 'https://api.github.com/repos/' + new URL(url).pathname.slice(1);
  const options = {credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(8000)};
  const response = await fetcher(api, {...options, headers:{Accept:'application/vnd.github+json'}});
  if (!response.ok) throw Error(response.status === 404 ? '找不到可公开访问的仓库' :
    response.status === 403 || response.status === 429 ? 'GitHub 暂时限制请求，请稍后再试' : '暂时无法读取 GitHub 仓库');
  const repo = await response.json();
  const description = typeof repo.description === 'string' ? repo.description.trim() : '';
  const sections = [description];
  try {
    const response = await fetcher(api + '/readme', {...options, headers:{Accept:'application/vnd.github.raw+json'}});
    if (response.ok) {
      for (const line of introduction(await response.text())) {
        if (sections.some(text => text && (line.includes(text) || text.includes(line)))) continue;
        sections.push(line);
        if (sections.join('\n').length >= 260 || sections.length === 4) break;
      }
    }
  } catch {}
  const summary = sections.filter(Boolean).join('\n');
  if (!summary) throw Error('仓库没有可用的公开简介，请手动填写');
  const characters = [...summary];
  return {title:repo.name || url.split('/').pop(), body:characters.length > 300 ? characters.slice(0,299).join('').trimEnd()+'…' : summary};
}
