export function mountVaultVersion(anchor, releaseUrl) {
  const doc = anchor.ownerDocument;
  const node = (tag, text) => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    return element;
  };
  const button = node('button', '版本');
  button.type = 'button';
  button.className = 'vault-version-badge';
  button.setAttribute('aria-haspopup', 'dialog');
  button.title = '查看最近版本记录';
  anchor.before(button);
  const dialog = node('dialog');
  dialog.className = 'vault-recovery-dialog vault-version-dialog';
  dialog.setAttribute('aria-label', '最近版本记录');
  const header = node('header');
  const close = node('button', '关闭');
  close.type = 'button';
  close.onclick = () => dialog.close();
  header.append(node('h2', '最近版本记录'), close);
  const list = node('div');
  list.setAttribute('aria-live', 'polite');
  dialog.append(header, list);
  doc.body.append(dialog);

  async function load() {
    try {
      const response = await fetch(releaseUrl, {cache:'no-store', signal:AbortSignal.timeout(8000)});
      if (!response.ok) throw Error();
      const info = await response.json();
      if (!/^\d+\.\d+\.\d+$/.test(info.version) || !Array.isArray(info.releases)) throw Error();
      button.textContent = 'v' + info.version;
      list.replaceChildren(...info.releases.slice(0, 8).map(entry => {
        const card = node('article'), changes = node('ul');
        changes.append(...entry.changes.map(change => node('li', change)));
        card.append(node('h3', 'v' + entry.version + ' · ' + entry.title),
          node('time', entry.date), changes);
        return card;
      }));
    } catch {
      list.replaceChildren(node('p', '版本记录暂时无法读取，请关闭后重试。'));
    }
  }
  button.onclick = () => {
    dialog.showModal();
    void load();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && dialog.open) dialog.close();
  });
  void load();
}
