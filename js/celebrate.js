// ₪1,000 day: streamers.
'use strict';

// ───────────── ₪1,000 day: streamers, once a day, on the phone that made the save ─────────────
const PARTY_AT = 1000;
function celebrate() {
  const day = localToday();
  if (store.get('bbl.party') === day || reduceMotion) return;
  store.set('bbl.party', day);
  setTimeout(() => {
    const sum = document.querySelector('.summary');
    const top = sum ? Math.max(40, sum.getBoundingClientRect().top + 10) : 80;
    if (sum) { sum.classList.remove('party-pop'); void sum.offsetWidth; sum.classList.add('party-pop'); }
    const fx = document.createElement('div');
    fx.className = 'party-fx';
    document.body.appendChild(fx);
    const W = window.innerWidth, H = window.innerHeight;
    const cols = ['#e8879f', '#d4a017', '#b58bd6', '#5fb89b', '#f08a5d', '#e8879f', '#4a9fd8'];
    const streamer = (c) => {
      const h = 46 + Math.random() * 30; let d = 'M5 0';
      for (let y = 8; y <= h; y += 8) d += ' Q ' + (y % 16 ? 13 : -3) + ' ' + (y - 4) + ' 5 ' + y;
      return '<svg width="18" height="' + (h + 4) + '" viewBox="-4 -2 18 ' + (h + 4) + '"><path d="' + d + '" fill="none" stroke="' + c + '" stroke-width="3.5" stroke-linecap="round"/></svg>';
    };
    const parts = [];
    [0, 1].forEach((side) => {
      const x0 = side ? W : 0, dir = side ? -1 : 1;
      for (let i = 0; i < 16; i++) {
        const el = document.createElement('div');
        el.innerHTML = '<div class="party-wig" style="animation-duration:' + (0.5 + Math.random() * 0.4).toFixed(2) + 's">' + streamer(cols[i % cols.length]) + '</div>';
        fx.appendChild(el);
        const a = (-70 + Math.random() * 55) * Math.PI / 180, sp = 5 + Math.random() * 4.5;
        parts.push({ el, x: x0, y: top, vx: dir * Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 360, vr: (Math.random() - 0.5) * 6, s: true, life: 0 });
      }
      for (let i = 0; i < 40; i++) {
        const el = document.createElement('div'), w = 6 + Math.random() * 4;
        el.className = 'party-bit';
        el.style.width = w + 'px'; el.style.height = (w / 2) + 'px'; el.style.background = cols[(i * 3) % cols.length];
        fx.appendChild(el);
        const a = (-80 + Math.random() * 75) * Math.PI / 180, sp = 3 + Math.random() * 6.5;
        parts.push({ el, x: x0, y: top, vx: dir * Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 360, vr: (Math.random() - 0.5) * 20, s: false, life: 0 });
      }
    });
    const step = () => {
      let alive = 0;
      for (const p of parts) {
        if (p.done) continue;
        p.life++; p.vy += 0.11; p.vx *= 0.985; p.vy *= 0.985; p.vy = Math.min(p.vy, p.s ? 1.9 : 2.6);
        p.x += p.vx; p.y += p.vy; p.r += p.vr * (p.s ? 0.15 : 1);
        const op = p.life > 170 ? Math.max(0, 1 - (p.life - 170) / 40) : 1;
        if (p.y > H + 40 || op <= 0) { p.done = true; p.el.remove(); continue; }
        alive++;
        p.el.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px) rotate(' + p.r + 'deg)';
        p.el.style.opacity = op;
      }
      if (alive) requestAnimationFrame(step); else fx.remove();
    };
    requestAnimationFrame(step);
  }, 650); // just as the count-up reaches the new total
}
