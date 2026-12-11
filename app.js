'use strict';

const $ = id => document.getElementById(id);
const STORAGE = 'baseball-interval-data-v1';
const bounds = { work: [1, 359999], rest: [0, 359999], sets: [1, 9999] };
const labels = { work: 'トレーニング（秒）', rest: 'レスト（秒）', sets: 'セット数' };
const defaults = () => ({version: 1, quick: {work: 30, rest: 15, sets: 5}, menus: [], programs: [], sound: true});
const validTiming = value => value && Object.entries(bounds).every(([key, [min, max]]) =>
  Number.isInteger(value[key]) && value[key] >= min && value[key] <= max);
const validName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 100;

function validate(data) {
  if (data?.version !== 1 || !validTiming(data.quick) || typeof data.sound !== 'boolean' ||
      !Array.isArray(data.menus) || !Array.isArray(data.programs)) throw Error('バックアップ形式が違います。');
  const menus = new Set();
  for (const menu of data.menus) {
    if (!validTiming(menu) || !validId(menu.id) || menus.has(menu.id) || !validName(menu.name) ||
        typeof menu.favorite !== 'boolean') throw Error('メニューのデータが無効です。');
    menus.add(menu.id);
  }
  const programs = new Set();
  for (const program of data.programs) {
    if (!program || !validId(program.id) || programs.has(program.id) || !validName(program.name) ||
        !Array.isArray(program.steps) || !program.steps.length || !program.steps.every(id => menus.has(id))) {
      throw Error('プログラムのデータが無効です。');
    }
    programs.add(program.id);
  }
  return data;
}

function notify(message) {
  $('status').textContent = message;
}

let data = defaults();
try {
  const saved = localStorage.getItem(STORAGE);
  if (saved) data = validate(JSON.parse(saved));
} catch {
  notify('保存データを読み込めませんでした。バックアップから復元できます。');
}

function commit(next) {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(next));
  } catch {
    notify('端末に保存できませんでした。空き容量やブラウザの設定を確認してください。');
    return false;
  }
  data = next;
  updateAudioRecovery();
  notify('');
  return true;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, label) {
  const node = element('button', text);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  node.onclick = action;
  return node;
}

function fillQuick() {
  for (const key of Object.keys(bounds)) $(key).value = data.quick[key];
  $('sound').textContent = data.sound ? '音 ON' : '音 OFF';
  $('sound').setAttribute('aria-pressed', String(data.sound));
  $('ticking')?.setAttribute('aria-pressed', String(data.ticking !== false));
  if ($('ticking')) $('ticking').textContent = data.ticking === false ? '動作音 OFF' : '動作音 ON';
}

function readQuick() {
  return Object.fromEntries(Object.keys(bounds).map(key => [key, $(key).valueAsNumber]));
}

function tab(id) {
  for (const node of document.querySelectorAll('[data-tab]')) {
    const active = node.dataset.tab === id;
    node.setAttribute('aria-pressed', String(active));
    $(node.dataset.tab).hidden = !active;
  }
}

const descriptions = { ready: '開始待ち', prep: '準備', work: 'トレーニング', rest: 'レスト', done: '終了' };
let phase = 'ready';
let queue = [];
let runTitle = '';
let menuIndex = 0;
let setNumber = 1;
let deadline = 0;
let remaining = 10000;
let paused = false;
let lastSecond = null;
let wakeLock = null;
let pendingLock = false;
let audioContext = null;
const active = () => phase !== 'ready' && phase !== 'done';
const now = () => performance.now();
const hasSpeech = () => 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const voiceEnabled = () => hasSpeech() && data.sound && data.voice !== false;

function stopVoice() {
  if (hasSpeech()) window.speechSynthesis.cancel();
}

function speak(text) {
  if (!voiceEnabled() || document.hidden) return;
  stopVoice();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'ja-JP';
  utterance.rate = 1.18;
  utterance.pitch = .8;
  utterance.volume = 1;
  const voices = window.speechSynthesis.getVoices().filter(voice => voice.lang.startsWith('ja'));
  utterance.voice = voices.find(voice => voice.localService) || voices[0] || null;
  window.speechSynthesis.speak(utterance);
}

function announcePhase() {
  if (phase === 'done') speak('よくやった！お疲れさま！');
  else if (remaining > 5000) {
    if (phase === 'work') speak(setNumber === queue[menuIndex].sets ? 'ラスト！全力でいこう！' : 'さあ、いくぞ！');
    else if (phase === 'rest') speak('よし、休め！');
  }
}

function clockTick() {
  if (!data.sound || data.ticking === false || document.hidden ||
      audioContext?.state !== 'running') return;
  const time = audioContext.currentTime;
  const oscillator = audioContext.createOscillator();
  const envelope = audioContext.createGain();
  oscillator.type = 'triangle';
  oscillator.frequency.setValueAtTime(2600, time);
  oscillator.frequency.exponentialRampToValueAtTime(1300, time + .025);
  envelope.gain.setValueAtTime(.0001, time);
  envelope.gain.exponentialRampToValueAtTime(.9, time + .002);
  envelope.gain.setValueAtTime(.9, time + .03);
  envelope.gain.exponentialRampToValueAtTime(.0001, time + .065);
  oscillator.connect(envelope).connect(audioContext.destination);
  oscillator.start(time);
  oscillator.stop(time + .07);
  oscillator.onended = () => {
    oscillator.disconnect();
    envelope.disconnect();
  };
}

function countdown(second, switched = false) {
  const spokenCount = second <= 5 && voiceEnabled();
  if (!switched && second > 3 && !spokenCount) clockTick();
  if (second >= 1 && second <= 5 && voiceEnabled()) speak(String(second));
  else if (second >= 1 && second <= 3) sound('countdown', switched ? .45 : 0);
  else if (second === 10 && phase === 'work') speak('あと10秒！出し切れ！');
}


function updateAudioRecovery() {
  const control = $('restoreAudio');
  if (!control) return;
  control.disabled = !data.sound;
  const interrupted = audioContext && audioContext.state !== 'running';
  control.textContent = interrupted ? '音を復帰（タップ）' : '音の確認';
}

function unlockAudio() {
  if (!data.sound || document.hidden) return Promise.resolve(false);
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return Promise.resolve(false);
    if (!audioContext || audioContext.state === 'closed') {
      audioContext = new Context();
      audioContext.onstatechange = updateAudioRecovery;
    }
    if (hasSpeech() && window.speechSynthesis.paused) window.speechSynthesis.resume();
    const context = audioContext;
    // Invoke resume synchronously so a tap's user activation is preserved.
    const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
    updateAudioRecovery();
    return resumed.then(() => {
      updateAudioRecovery();
      return context === audioContext && context.state === 'running';
    }).catch(() => {
      updateAudioRecovery();
      return false;
    });
  } catch {
    updateAudioRecovery();
    notify('音を再生できません。「音の確認」から再試行してください。');
    return Promise.resolve(false);
  }
}

function recoverAfterSleep() {
  if (document.hidden) {
    stopVoice();
  } else if (audioContext) {
    unlockAudio();
  }
  tick();
  syncWakeLock();
}

function sound(kind, delay = 0) {
  if (!data.sound || audioContext?.state !== 'running') return;
  const patterns = {
    countdown: [.1],
    work: [.55],
    rest: [.23, .23],
    done: [1.5]
  };
  let time = audioContext.currentTime + delay;
  for (const duration of patterns[kind] || []) {
    const envelope = audioContext.createGain();
    const peak = kind === 'countdown' ? .55 : .9;
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(peak, time + .008);
    envelope.gain.setValueAtTime(peak, time + duration - .025);
    envelope.gain.linearRampToValueAtTime(0, time + duration);
    envelope.connect(audioContext.destination);

    // Two close square-wave tones create the rough arena horn timbre.
    const frequencies = kind === 'countdown' ? [880] : [180, 225];
    for (const frequency of frequencies) {
      const oscillator = audioContext.createOscillator();
      const level = audioContext.createGain();
      oscillator.type = 'square';
      oscillator.frequency.value = frequency;
      level.gain.value = 1 / frequencies.length;
      oscillator.connect(level).connect(envelope);
      oscillator.start(time);
      oscillator.stop(time + duration);
      oscillator.onended = () => {
        oscillator.disconnect();
        level.disconnect();
      };
    }
    time += duration + .14;
  }
}

async function syncWakeLock() {
  if (!active() || paused || document.hidden) {
    const lock = wakeLock;
    wakeLock = null;
    if (lock) lock.release().catch(() => {});
    return;
  }
  if (wakeLock || pendingLock) return;
  if (!navigator.wakeLock) {
    notify('この環境ではスリープ防止を利用できません。');
    return;
  }
  pendingLock = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!active() || paused || document.hidden) {
      await lock.release();
      return;
    }
    wakeLock = lock;
    lock.addEventListener('release', () => {
      if (wakeLock === lock) wakeLock = null;
    });
  } catch {
    if (active() && !paused && !document.hidden) notify('端末の状態によりスリープ防止を有効にできませんでした。');
  } finally {
    pendingLock = false;
  }
}

function renderTimer() {
  const seconds = Math.ceil(remaining / 1000);
  const pad = number => String(number).padStart(2, '0');
  const display = seconds >= 3600
    ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    : [Math.floor(seconds / 60), seconds % 60];
  $('board').dataset.phase = phase;
  const label = descriptions[phase] + (paused ? ' · 一時停止' : '');
  if ($('phase').textContent !== label) $('phase').textContent = label;
  $('clock').classList.toggle('long', display.length === 3);
  $('clock').textContent = display.map(pad).join(':');
  const menu = queue[menuIndex];
  $('set').textContent = 'セット ' + setNumber + ' / ' + (menu?.sets ?? (readQuick().sets || data.quick.sets));
  $('runName').textContent = queue.length > 1
    ? runTitle + ' · ' + (menuIndex + 1) + '/' + queue.length + ' · ' + menu.name
    : runTitle || 'クイック設定';
  $('start').textContent = active() ? (paused ? '再開' : '一時停止') : (phase === 'done' ? 'もう一度' : '開始');
  $('skip').disabled = !active() || phase === 'prep';
  $('reset').disabled = phase === 'ready';
  for (const key of Object.keys(bounds)) $(key).disabled = active();
  $('saveQuick').disabled = active();
  document.body.dataset.running = String(active());
}

function enter(next, seconds, base) {
  phase = next;
  remaining = seconds * 1000;
  deadline = base + remaining;
  lastSecond = seconds > 5 ? seconds : null;
}

function advance(base) {
  const menu = queue[menuIndex];
  if (phase === 'prep') enter('work', menu.work, base);
  else if (phase === 'rest') {
    setNumber++;
    enter('work', menu.work, base);
  } else if (setNumber < menu.sets) {
    if (menu.rest) enter('rest', menu.rest, base);
    else {
      setNumber++;
      enter('work', menu.work, base);
    }
  } else if (menuIndex + 1 < queue.length) {
    menuIndex++;
    setNumber = 1;
    enter('work', queue[menuIndex].work, base);
  } else {
    paused = false;
    enter('done', 0, base);
    syncWakeLock();
  }
}

function tick() {
  if (!active() || paused) return;
  const time = now();
  let switched = false;
  while (active() && time >= deadline) {
    advance(deadline);
    switched = true;
  }
  remaining = Math.max(0, deadline - time);
  if (switched) {
    sound(phase);
    announcePhase();
  }
  const second = Math.ceil(remaining / 1000);
  if (second !== lastSecond) {
    countdown(second, switched);
    lastSecond = second;
    renderTimer();
  } else if (switched) renderTimer();
}

function start(menus, name) {
  if (active()) {
    notify('実行中のタイマーをリセットすると、別のメニューを開始できます。');
    return;
  }
  unlockAudio();
  notify('');
  queue = menus.map(menu => ({...menu}));
  runTitle = name;
  menuIndex = 0;
  setNumber = 1;
  paused = false;
  enter('prep', 10, now());
  speak('よーし、構えろ！');
  renderTimer();
  syncWakeLock();
  $('board').scrollIntoView({block: 'nearest'});
}

function quickStart() {
  if (!$('quickForm').reportValidity()) {
    tab('quick');
    $('quickForm').reportValidity();
    return;
  }
  start([readQuick()], 'クイック設定');
}

$('start').onclick = () => {
  if (!active()) {
    if (phase === 'done') start(queue, runTitle);
    else quickStart();
    return;
  }
  unlockAudio();
  if (paused) {
    deadline = now() + remaining;
    paused = false;
  } else {
    tick();
    if (!active()) return;
    paused = true;
    stopVoice();
  }
  renderTimer();
  syncWakeLock();
};
$('quickForm').onsubmit = event => {
  event.preventDefault();
  if (!active()) quickStart();
};
$('skip').onclick = () => {
  if (!active() || phase === 'prep') return;
  unlockAudio();
  stopVoice();
  advance(now());
  if (paused) renderTimer();
  else {
    sound(phase);
    announcePhase();
    if (remaining > 0 && remaining <= 5000) {
      lastSecond = Math.ceil(remaining / 1000);
      countdown(lastSecond, true);
    }
    renderTimer();
  }
};
$('reset').onclick = () => {
  stopVoice();
  phase = 'ready';
  queue = [];
  runTitle = '';
  setNumber = 1;
  remaining = 10000;
  paused = false;
  notify('');
  syncWakeLock();
  renderTimer();
};
$('sound').onclick = () => {
  if (commit({...data, sound: !data.sound})) {
    $('sound').textContent = data.sound ? '音 ON' : '音 OFF';
    $('sound').setAttribute('aria-pressed', String(data.sound));
    unlockAudio();
    if (!data.sound) stopVoice();
  }
};
for (const key of Object.keys(bounds)) $(key).addEventListener('change', () => {
  const quick = readQuick();
  if (validTiming(quick)) commit({...data, quick});
  if (phase === 'ready') renderTimer();
});
document.addEventListener('visibilitychange', recoverAfterSleep);
window.addEventListener('pageshow', recoverAfterSleep);
window.addEventListener('focus', recoverAfterSleep);
function recoverAudioOnGesture() {
  if (audioContext && (audioContext.state !== 'running' ||
      (hasSpeech() && window.speechSynthesis.paused))) unlockAudio();
}
document.addEventListener('pointerdown', recoverAudioOnGesture, {capture: true, passive: true});
document.addEventListener('keydown', recoverAudioOnGesture, {capture: true});
setInterval(tick, 40);

function updateList(key, list) {
  if (!commit({...data, [key]: list})) return false;
  renderLists();
  return true;
}

function move(list, index, offset) {
  const next = [...list];
  const target = index + offset;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function menuFor(id) {
  return data.menus.find(menu => menu.id === id);
}

function duplicateName(name) {
  return name.slice(0, 95) + ' コピー';
}

function renderLists() {
  for (const [key, container] of [['menus', $('menuList')], ['programs', $('programList')]]) {
    const isMenu = key === 'menus';
    const list = data[key];
    container.replaceChildren();
    const visible = isMenu && $('favorites').checked ? list.filter(item => item.favorite) : list;
    if (!visible.length) container.append(element('p', '表示できる項目がありません。', 'muted'));
    for (const item of visible) {
      const index = list.indexOf(item);
      const row = element('article', undefined, 'item');
      const head = element('div', undefined, 'rowhead');
      head.append(element('strong', item.name));
      if (isMenu) {
        const favorite = button(item.favorite ? '★' : '☆', () => updateList(key, list.map(entry =>
          entry === item ? {...item, favorite: !item.favorite} : entry)), item.name + 'のお気に入り');
        favorite.setAttribute('aria-pressed', String(item.favorite));
        head.append(favorite);
      }
      const summary = isMenu
        ? 'トレーニング ' + item.work + '秒 · レスト ' + item.rest + '秒 · ' + item.sets + 'セット'
        : item.steps.map(id => menuFor(id).name).join(' → ');
      const actions = element('div', undefined, 'actions');
      const up = button('↑', () => updateList(key, move(list, index, -1)), item.name + 'を上へ');
      const down = button('↓', () => updateList(key, move(list, index, 1)), item.name + 'を下へ');
      up.disabled = index === 0;
      down.disabled = index === list.length - 1;
      actions.append(
        button('開始', () => start(isMenu ? [item] : item.steps.map(menuFor), item.name), item.name + 'を開始'),
        button('編集', () => openEditor(key, item), item.name + 'を編集'),
        button('複製', () => updateList(key, [...list, {...item, id: newId(), name: duplicateName(item.name)}]), item.name + 'を複製'),
        up, down, button('削除', () => remove(key, item), item.name + 'を削除')
      );
      row.append(head, element('div', summary, 'muted'), actions);
      container.append(row);
    }
  }
}

function remove(key, item) {
  const programs = key === 'menus' ? data.programs.filter(program => program.steps.includes(item.id)) : [];
  const extra = programs.length ? '\n使用中のプログラムからもこのメニューを外します。空になるプログラムは削除されます。' : '';
  if (!confirm('「' + item.name + '」を削除しますか？' + extra)) return;
  const next = {...data, [key]: data[key].filter(entry => entry.id !== item.id)};
  if (programs.length) next.programs = data.programs.map(program => ({
    ...program, steps: program.steps.filter(id => id !== item.id)
  })).filter(program => program.steps.length);
  if (commit(next)) renderLists();
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
let editing;

function openEditor(key, item, preset = data.quick) {
  if (key === 'programs' && !data.menus.length) {
    tab('menus');
    notify('プログラムを作るには、先にメニューを保存してください。');
    return;
  }
  editing = {key, item, steps: [...(item?.steps ?? [])]};
  $('editTitle').textContent = (key === 'menus' ? 'メニュー' : 'プログラム') + (item ? 'を編集' : 'を作成');
  $('editName').value = item?.name ?? '';
  $('editError').textContent = '';
  const box = $('editContent');
  box.replaceChildren();
  if (key === 'menus') {
    const fields = element('div', undefined, 'fields');
    for (const [field, [min, max]] of Object.entries(bounds)) {
      const label = element('label', labels[field]);
      const input = element('input');
      Object.assign(input, {id: 'edit-' + field, type: 'number', min, max, step: 1,
        inputMode: 'numeric', required: true, value: (item ?? preset)[field]});
      label.append(input);
      fields.append(label);
    }
    box.append(fields);
  } else {
    const label = element('label', '追加するメニュー');
    const select = element('select');
    for (const menu of data.menus) {
      const option = element('option', menu.name);
      option.value = menu.id;
      select.append(option);
    }
    label.append(select);
    box.append(label, button('＋ メニューを追加', () => {
      editing.steps.push(select.value);
      renderSteps();
    }), Object.assign(element('div'), {id: 'steps'}));
    renderSteps();
  }
  $('editor').showModal();
}

function renderSteps() {
  const box = $('steps');
  box.replaceChildren();
  if (!editing.steps.length) box.append(element('p', '実行する順にメニューを追加してください。', 'muted'));
  editing.steps.forEach((id, index) => {
    const row = element('div', undefined, 'item rowhead');
    const actions = element('div', undefined, 'actions');
    const up = button('↑', () => {
      editing.steps = move(editing.steps, index, -1);
      renderSteps();
    }, (index + 1) + '番目を上へ');
    const down = button('↓', () => {
      editing.steps = move(editing.steps, index, 1);
      renderSteps();
    }, (index + 1) + '番目を下へ');
    up.disabled = index === 0;
    down.disabled = index === editing.steps.length - 1;
    actions.append(up, down, button('外す', () => {
      editing.steps.splice(index, 1);
      renderSteps();
    }, (index + 1) + '番目を外す'));
    row.append(element('span', (index + 1) + '. ' + menuFor(id).name), actions);
    box.append(row);
  });
}

$('editForm').onsubmit = event => {
  event.preventDefault();
  const {key, item, steps} = editing;
  const name = $('editName').value.trim();
  if (!validName(name) || (key === 'programs' && !steps.length)) {
    $('editError').textContent = !validName(name) ? '名前を入力してください。' : 'メニューを1つ以上追加してください。';
    return;
  }
  const value = {id: item?.id ?? newId(), name};
  if (key === 'menus') {
    for (const field of Object.keys(bounds)) value[field] = $('edit-' + field).valueAsNumber;
    value.favorite = item?.favorite ?? false;
  } else value.steps = steps;
  const list = item ? data[key].map(entry => entry.id === item.id ? value : entry) : [...data[key], value];
  if (updateList(key, list)) {
    $('editor').close();
    tab(key);
  } else $('editError').textContent = '端末に保存できませんでした。';
};

$('cancel').onclick = () => $('editor').close();
$('newMenu').onclick = () => openEditor('menus');
$('newProgram').onclick = () => openEditor('programs');
$('saveQuick').onclick = () => {
  if ($('quickForm').reportValidity()) openEditor('menus', null, readQuick());
};
$('favorites').onchange = renderLists;
for (const node of document.querySelectorAll('[data-tab]')) node.onclick = () => tab(node.dataset.tab);
$('export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
  const link = Object.assign(element('a'), {href: url, download: 'baseball-timer-backup.json'});
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  try {
    const next = validate(JSON.parse(await file.text()));
    if (!confirm('この端末のメニュー、プログラム、設定をバックアップの内容で置き換えますか？')) return;
    if (commit(next)) {
      fillQuick();
      renderLists();
      renderTimer();
      notify('バックアップを復元しました。');
    }
  } catch {
    notify('復元できませんでした。有効なバックアップJSONを選択してください。');
  }
};

fillQuick();
renderLists();
renderTimer();
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    notify('オフライン用データを準備できませんでした。');
  });
}


// Keep the same timer elements active while changing only the layout.
const enlargeButton = button('拡大表示', () => {
  const expanded = document.body.classList.toggle('timer-expanded');
  enlargeButton.textContent = expanded ? '元の表示' : '拡大表示';
  enlargeButton.setAttribute('aria-pressed', String(expanded));
  window.scrollTo(0, 0);
});
enlargeButton.id = 'enlarge';
enlargeButton.setAttribute('aria-pressed', 'false');
document.querySelector('header').append(enlargeButton);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('timer-expanded')) {
    enlargeButton.click();
  }
});

function renderVoiceButton() {
  const enabled = data.voice !== false;
  voiceButton.textContent = enabled ? '掛け声 ON' : '掛け声 OFF';
  voiceButton.setAttribute('aria-pressed', String(enabled));
}
const voiceButton = button('掛け声 ON', () => {
  if (commit({...data, voice: data.voice === false})) {
    renderVoiceButton();
    stopVoice();
    speak('よーし、いくぞ！');
  }
});
voiceButton.id = 'voice';
voiceButton.disabled = !hasSpeech();
if (!hasSpeech()) voiceButton.textContent = '音声非対応';
else renderVoiceButton();
document.querySelector('header').append(voiceButton);


const tickingButton = button('動作音 ON', () => {
  if (commit({...data, ticking: data.ticking === false})) {
    const enabled = data.ticking !== false;
    tickingButton.textContent = enabled ? '動作音 ON' : '動作音 OFF';
    tickingButton.setAttribute('aria-pressed', String(enabled));
    unlockAudio();
    if (enabled) clockTick();
  }
});
tickingButton.id = 'ticking';
tickingButton.textContent = data.ticking === false ? '動作音 OFF' : '動作音 ON';
tickingButton.setAttribute('aria-pressed', String(data.ticking !== false));
document.querySelector('header').append(tickingButton);

const restoreAudioButton = button('音の確認', () => {
  // Rebuild even a running-but-silent output route after an iOS interruption.
  if (audioContext) {
    audioContext.onstatechange = null;
    audioContext.close().catch(() => {});
    audioContext = null;
  }
  unlockAudio().then(ready => {
    if (ready && data.sound && !document.hidden) sound('work');
  });
  syncWakeLock();
});
restoreAudioButton.id = 'restoreAudio';
document.querySelector('header').append(restoreAudioButton);
updateAudioRecovery();
