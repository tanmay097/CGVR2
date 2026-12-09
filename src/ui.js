// =====================================================================
// ui.js – HTML user interface: start screen, toolbar, info panel, quiz.
// It knows nothing about Three.js; it just emits events that main.js
// listens to (a tiny event-emitter pattern).
// =====================================================================
import organData from './data/organs.json';

const $ = (id) => document.getElementById(id);

export class UI {
  constructor() {
    this.handlers = {};
    this.quiz = { active: false, target: null, score: 0, asked: 0, pool: [], locked: false };

    // ---- start screen
    $('btn-3d').onclick = () => this.emit('start', 'desktop');
    $('btn-ar').onclick = () => this.emit('start', 'ar');
    $('btn-vr').onclick = () => this.emit('start', 'vr');
    $('btn-cam-ar').onclick = () => this.emit('start', 'camar');
    $('cam-exit').onclick = () => this.emit('cam-exit');
    $('btn-gyro').onclick = () => this.emit('gyro');
    $('btn-cardboard').onclick = () => this.emit('cardboard');
    $('btn-back').onclick = () => this.emit('back');

    // ---- layer toggles
    document.querySelectorAll('[data-layer]').forEach((b) => {
      b.onclick = () => {
        b.classList.toggle('on');
        this.emit('layer', b.dataset.layer, b.classList.contains('on'));
      };
    });
    $('btn-explode').onclick = () => this.emit('explode');
    $('btn-labels').onclick = (e) => {
      e.currentTarget.classList.toggle('on');
      this.emit('labels', e.currentTarget.classList.contains('on'));
    };
    $('btn-quiz').onclick = () => (this.quiz.active ? this.endQuiz() : this.emit('quiz-start'));
    $('quiz-skip').onclick = () => this.nextQuestion();
    $('quiz-end').onclick = () => this.endQuiz();

    $('info-close').onclick = () => {
      this.hideInfo();
      this.emit('deselect');
    };

    // ---- AR buttons
    document.querySelectorAll('[data-ar]').forEach((b) => {
      b.onclick = () => this.emit('ar', b.dataset.ar);
    });
  }

  on(evt, fn) { (this.handlers[evt] ||= []).push(fn); }
  emit(evt, ...args) { (this.handlers[evt] || []).forEach((fn) => fn(...args)); }

  // Enable the AR/VR buttons. Without WebXR they fall back to:
  //   AR → camera body-tracking (webcam / iPhone Continuity Camera)
  //   VR → in-browser journey (mouse/touch/gyro look, Cardboard split-screen)
  setSupport({ ar, vr, camera }) {
    $('btn-ar').disabled = !ar && !camera;
    $('btn-vr').disabled = false;
    $('btn-ar').textContent = ar ? '📱 Enter AR' : '📷 Enter AR (camera body tracking)';
    $('btn-vr').textContent = vr ? '🥽 Enter VR' : '🥽 Enter VR (in-browser journey)';
    $('btn-cam-ar').classList.toggle('hidden', !ar || !camera); // extra option only when WebXR AR exists
    let msg;
    if (!window.isSecureContext) msg = '⚠️ Camera & WebXR need HTTPS – open the https:// address.';
    else msg = `WebXR AR: ${ar ? '✅' : '❌ → camera AR'} · WebXR VR: ${vr ? '✅' : '❌ → in-browser VR'}`;
    $('xr-status').textContent = msg;
  }

  // Switch between start screen and the HUD for a mode
  showStart() {
    $('start-screen').classList.remove('hidden');
    $('hud').classList.add('hidden');
    document.body.classList.remove('ar', 'vr', 'camar', 'scanning', 'stereo');
    this.hideInfo();
    this.endQuiz();
  }

  showHUD(mode) {
    $('start-screen').classList.add('hidden');
    $('hud').classList.remove('hidden');
    $('mode-chip').textContent = { desktop: '3D', ar: 'AR', vr: 'VR', camar: 'AR · camera' }[mode];
    document.body.classList.toggle('ar', mode === 'ar');
    document.body.classList.toggle('vr', mode === 'vr');
    document.body.classList.toggle('camar', mode === 'camar');
    $('ar-controls').classList.toggle('hidden', mode !== 'ar');
    $('vr-controls').classList.toggle('hidden', mode !== 'vr');
    $('cam-controls').classList.toggle('hidden', mode !== 'camar');
    $('btn-back').classList.toggle('hidden', mode === 'ar');
  }

  setARHint(text) { $('ar-hint').textContent = text; }

  setExploded(on) { $('btn-explode').classList.toggle('on', on); }

  // Make the layer buttons match the scene (e.g. quiz forces organs on)
  setLayerButton(layer, on) {
    document.querySelector(`[data-layer="${layer}"]`).classList.toggle('on', on);
  }

  // ---------------- info panel ----------------
  showInfo(id) {
    const d = organData[id];
    $('info-system').textContent = d.system;
    $('info-name').textContent = d.name;
    $('info-function').textContent = d.function;
    $('info-facts').innerHTML = d.facts.map((f) => `<li>${f}</li>`).join('');
    $('info-panel').classList.remove('hidden');
  }

  hideInfo() { $('info-panel').classList.add('hidden'); }

  toast(msg, type = '', ms = 1400) {
    const t = $('toast');
    t.textContent = msg;
    t.className = `show ${type}`;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => (t.className = ''), ms);
  }

  // ---------------- quiz ----------------
  // pool = ids of organs that are visible right now
  startQuiz(pool) {
    Object.assign(this.quiz, { active: true, score: 0, asked: 0, pool, target: null, locked: false });
    $('btn-quiz').classList.add('on');
    $('quiz-bar').classList.remove('hidden');
    this.hideInfo();
    this.nextQuestion();
  }

  nextQuestion() {
    const q = this.quiz;
    if (!q.active) return;
    let next;
    do next = q.pool[Math.floor(Math.random() * q.pool.length)];
    while (q.pool.length > 1 && next === q.target);
    q.target = next;
    q.locked = false;
    q.asked++;
    $('quiz-prompt').textContent = `Tap the ${organData[next].name.toLowerCase()}`;
    this._updateScore();
  }

  // Returns true if the answer was correct
  answer(id) {
    const q = this.quiz;
    if (!q.active || q.locked) return false;
    if (id === q.target) {
      q.score++;
      q.locked = true;
      this.toast(`✓ Correct! That's the ${organData[id].name.toLowerCase()}`, 'ok');
      this._updateScore();
      setTimeout(() => this.nextQuestion(), 1300);
      return true;
    }
    this.toast(`✗ That's the ${organData[id].name.toLowerCase()} – try again`, 'bad');
    return false;
  }

  endQuiz() {
    if (this.quiz.active && this.quiz.asked > 0) {
      this.toast(`Quiz finished: ${this.quiz.score} correct`, '', 2000);
    }
    this.quiz.active = false;
    $('btn-quiz').classList.remove('on');
    $('quiz-bar').classList.add('hidden');
    this.emit('quiz-end');
  }

  _updateScore() {
    $('quiz-score').textContent = `${this.quiz.score} / ${this.quiz.asked}`;
  }
}
