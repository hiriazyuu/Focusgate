(() => {
  const $ = (id) => document.getElementById(id);
  let settings = { ...FG.DEFAULT_SETTINGS };
  let savedTimer = null;

  async function load() {
    const d = await chrome.storage.local.get('settings');
    settings = { ...FG.DEFAULT_SETTINGS, ...(d.settings || {}) };
    render();
  }

  async function save(patch) {
    settings = { ...settings, ...patch };
    await chrome.storage.local.set({ settings });
    render();
    const el = $('saved');
    el.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => el.classList.remove('show'), 1400);
  }

  function renderChips(key) {
    const box = $(key);
    box.replaceChildren();
    const list = settings[key] || [];
    if (!list.length) {
      const none = document.createElement('span');
      none.className = 'none';
      none.textContent = 'まだありません';
      box.append(none);
      return;
    }
    for (const host of list) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.title = `${host} を外す`;
      x.addEventListener('click', () => save({ [key]: settings[key].filter((d) => d !== host) }));
      chip.append(host, x);
      box.append(chip);
    }
  }

  function render() {
    document.querySelectorAll('input[name=scope]').forEach((r) => { r.checked = r.value === settings.scope; });
    $('allowSection').classList.toggle('dim', settings.scope !== 'all');
    renderChips('sites');
    renderChips('allowSites');
    document.querySelectorAll('[data-key]').forEach((el) => { el.checked = !!settings[el.dataset.key]; });
    if (document.activeElement !== $('dailyLimitMin')) $('dailyLimitMin').value = settings.dailyLimitMin;
  }

  document.querySelectorAll('input[name=scope]').forEach((r) => {
    r.addEventListener('change', () => save({ scope: r.value }));
  });

  document.querySelectorAll('form.add').forEach((form) => {
    const input = form.querySelector('input');
    input.addEventListener('input', () => input.classList.remove('error'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const host = FG.normHost(input.value);
      if (!host) { input.classList.add('error'); return; }
      const key = form.dataset.list;
      save({ [key]: [...new Set([...(settings[key] || []), host])] });
      input.value = '';
    });
  });

  document.querySelectorAll('[data-key]').forEach((el) => {
    el.addEventListener('change', () => save({ [el.dataset.key]: el.checked }));
  });

  $('dailyLimitMin').addEventListener('change', (e) => {
    const v = Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0)));
    save({ dailyLimitMin: v });
  });

  let resetArmed = false;
  $('reset').addEventListener('click', () => {
    if (!resetArmed) {
      resetArmed = true;
      $('reset').textContent = 'もう一度押すと初期状態に戻します';
      setTimeout(() => { resetArmed = false; $('reset').textContent = '誘惑サイトと許可サイトを初期状態に戻す'; }, 4000);
      return;
    }
    resetArmed = false;
    $('reset').textContent = '誘惑サイトと許可サイトを初期状態に戻す';
    save({ sites: [...FG.DEFAULT_SETTINGS.sites], allowSites: [...FG.DEFAULT_SETTINGS.allowSites] });
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings) {
      settings = { ...FG.DEFAULT_SETTINGS, ...(ch.settings.newValue || {}) };
      render();
    }
  });

  load();
})();
