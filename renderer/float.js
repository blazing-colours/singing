const noteEl = document.getElementById("fNote");
const centsEl = document.getElementById("fCents");
const hzEl = document.getElementById("fHz");
const fillEl = document.getElementById("fFill");
const cardEl = document.getElementById("card");

let lastAt = 0;

function colorFor(cents) {
  const a = Math.abs(cents);
  if (a <= 10) return "#35d08a";
  if (a <= 25) return "#9ad84a";
  if (a <= 45) return "#f5b544";
  return "#ff5d5d";
}

function showIdle() {
  noteEl.textContent = "--";
  noteEl.style.color = "#3f4453";
  centsEl.textContent = "待机";
  centsEl.style.color = "#7d8496";
  hzEl.textContent = "";
  fillEl.style.width = "0%";
  fillEl.style.left = "50%";
  fillEl.style.background = "#3a3f4f";
}

window.desktop.onPitch((d) => {
  lastAt = performance.now();

  if (!d.ok) {
    showIdle();
    return;
  }

  const cents = d.cents;
  const a = Math.abs(cents);
  const col = colorFor(cents);

  noteEl.textContent = d.label;
  noteEl.style.color = col;

  const sign = cents > 0 ? "+" : "";
  centsEl.textContent = `${sign}${cents.toFixed(0)} 音分`;
  centsEl.style.color = col;
  hzEl.textContent = `${d.freq.toFixed(1)} Hz`;

  const half = Math.min(50, (a / 50) * 50);
  if (cents >= 0) {
    fillEl.style.left = "50%";
    fillEl.style.width = `${half}%`;
  } else {
    fillEl.style.left = `${50 - half}%`;
    fillEl.style.width = `${half}%`;
  }
  fillEl.style.background = col;
});

// 没有新数据就回到待机，避免最后残留的读数迷惑视线
setInterval(() => {
  if (performance.now() - lastAt > 1200) showIdle();
}, 400);

document.getElementById("fOpen").addEventListener("click", () => window.desktop.showApp());
document.getElementById("fClose").addEventListener("click", () => window.desktop.toggleFloat());
cardEl.addEventListener("dblclick", () => window.desktop.showApp());

showIdle();
