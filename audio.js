/**
 * GeoCapital — Motor de Áudio Sintetizado (Web Audio API) & Confetes
 */

window.SoundFX = (() => {
  let ctx = null;
  let enabled = true;
  let volume = 0.6;

  function ensureContext() {
    if (!enabled) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        ctx = new AudioCtx();
      }
    }
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function playTone(freq, duration, type = "sine", delay = 0, gainScale = 0.25) {
    const audio = ensureContext();
    if (!audio) return;

    const now = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const peak = Math.max(0.001, volume * gainScale);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(audio.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  return {
    configure(isEnabled, volPercent) {
      enabled = Boolean(isEnabled);
      volume = Math.max(0, Math.min(1, Number(volPercent) / 100));
    },

    click() {
      playTone(540, 0.06, "triangle", 0, 0.14);
    },

    correct(streak = 1) {
      const boost = Math.min(streak, 6) * 28;
      playTone(523.25 + boost, 0.14, "sine", 0, 0.24);
      playTone(659.25 + boost, 0.18, "sine", 0.07, 0.24);
      if (streak >= 3) {
        playTone(783.99 + boost, 0.22, "triangle", 0.14, 0.22);
      }
    },

    wrong() {
      playTone(210, 0.16, "sawtooth", 0, 0.16);
      playTone(155, 0.24, "sawtooth", 0.11, 0.16);
    },

    lifeline() {
      playTone(440, 0.09, "sine", 0, 0.18);
      playTone(660, 0.12, "sine", 0.06, 0.18);
    },

    victory() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, idx) => {
        playTone(n, 0.26, "triangle", idx * 0.09, 0.24);
      });
    },

    gameOver() {
      const notes = [330, 293.66, 261.63, 196];
      notes.forEach((n, idx) => {
        playTone(n, 0.24, "sine", idx * 0.11, 0.2);
      });
    }
  };
})();

window.ConfettiFX = (() => {
  const canvas = document.getElementById("confetti-canvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  let particles = [];
  let rafId = null;

  function resize() {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }

  window.addEventListener("resize", resize);
  resize();

  function loop() {
    if (!ctx || !canvas) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    particles = particles.filter((p) => p.life > 0 && p.y < canvas.height + 30);

    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.22; // gravity
      p.vx *= 0.99;
      p.rot += p.vRot;
      p.life -= 1;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = Math.min(1, p.life / 30);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
      ctx.restore();
    }

    if (particles.length > 0) {
      rafId = requestAnimationFrame(loop);
    } else {
      rafId = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  return {
    burst(count = 70, originX = window.innerWidth / 2, originY = window.innerHeight * 0.35) {
      if (document.body.classList.contains("reduced-motion") || !ctx) return;
      const palette = ["#38bdf8", "#a855f7", "#22c55e", "#f59e0b", "#f43f5e", "#ffffff"];

      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 3 + Math.random() * 9;
        particles.push({
          x: originX,
          y: originY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 4,
          size: 6 + Math.random() * 7,
          rot: Math.random() * Math.PI,
          vRot: (Math.random() - 0.5) * 0.24,
          color: palette[Math.floor(Math.random() * palette.length)],
          life: 65 + Math.floor(Math.random() * 45)
        });
      }

      if (!rafId) {
        rafId = requestAnimationFrame(loop);
      }
    }
  };
})();
