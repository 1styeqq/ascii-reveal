import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./motion.js";
import styles from "./style.module.css";

const CHARS = "........:::=+xX#0369";
const DENSE_FROM = CHARS.lastIndexOf(".") + 1;
const DENSE = CHARS.slice(DENSE_FROM);
const FONT_SIZE = 14;
const COLUMNS = 25;
const DPR = 2;
const CELL_APPEAR_MS = 2;
const SCRAMBLE_COUNT = 10;
const SCRAMBLE_SPEED_MS = 100;
const CHAR_INK = "#111";
const BOX_ASPECT = 4 / 5;
const EMPTY_CELL = -1;
const REVEAL_SPREAD_MS = 600; // LCP için kısa tutuldu (önceden 1500)
const COLOR_MS = 420;
const RESOLVE_STEP_MS = 90;
const RESOLVE_SCALES = [2, 4, 8];

const GLYPHS = [...new Set(CHARS)];
const atlases = new Map();

/* her karakter bir kez şeride çizilir, hücreler buradan kopyalanır: 15 karede
   yüzlerce fillText yerine tek drawImage, tüm kareler aynı şeridi paylaşır */
function glyphAtlas(cellW, cellH, scale) {
  if (atlases.has(scale)) return atlases.get(scale);
  const atlas = document.createElement("canvas");
  atlas.width = Math.ceil(GLYPHS.length * cellW * scale);
  atlas.height = Math.ceil(cellH * scale);
  const ctx = atlas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.font = `${FONT_SIZE}px monospace`;
  ctx.textBaseline = "top";
  ctx.fillStyle = CHAR_INK;
  GLYPHS.forEach((glyph, i) => ctx.fillText(glyph, i * cellW, 0));
  atlases.set(scale, atlas);
  return atlas;
}

const randomDense = () => DENSE[Math.floor(Math.random() * DENSE.length)];

const shuffle = (list) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

// object-fit: contain ile aynı yerleşim
function containRect(img, boxWidth, boxHeight) {
  const fit = img.naturalWidth / img.naturalHeight / BOX_ASPECT;
  const width = fit > 1 ? boxWidth : boxWidth * fit;
  const height = fit > 1 ? boxHeight / fit : boxHeight;
  return {
    x: (boxWidth - width) / 2,
    y: (boxHeight - height) / 2,
    width,
    height,
  };
}

/* görseli küçük örnekler; her hücre için parlaklığa denk gelen karakteri ve
   köprüde kullanılacak rengi çıkarır, görselin dışındaki hücreler boş kalır */
function toCells(img, rows) {
  const sample = document.createElement("canvas");
  sample.width = COLUMNS;
  sample.height = rows;
  const ctx = sample.getContext("2d", { willReadFrequently: true });
  const { x, y, width, height } = containRect(img, COLUMNS, rows);
  ctx.drawImage(img, x, y, width, height);
  const { data } = ctx.getImageData(0, 0, COLUMNS, rows);
  const colors = [];

  const cells = Array.from({ length: COLUMNS * rows }, (_, i) => {
    const p = i * 4;
    if (data[p + 3] < 128) return EMPTY_CELL;
    colors[i] = `rgb(${data[p]} ${data[p + 1]} ${data[p + 2]})`;
    const brightness =
      (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) / 255;
    return Math.min(CHARS.length - 1, Math.floor((1 - brightness) * CHARS.length));
  });

  return { cells, colors };
}

/* görsel önce karakterlerden kurulur, koyu hücreler bir süre karışır. sonra
   karakterler tek tek renkli piksele döner, pikseller kademeli incelir ve
   fotoğrafa varılır. fade yoktur, her aşama sert adımlarla geçer.
   gate ortak eşiktir: { settled, openAt, after } — after kadar kare ASCII'sini
   bitirince hepsi, kendi ASCII'si sürse bile fotoğrafa dönmeye başlayabilir. */
export default function AsciiReveal({
  src,
  alt = "",
  delay = 0,
  gate,
  className = "",
  style,
}) {
  const imgRef = useRef(null);
  const canvasRef = useRef(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const img = imgRef.current;
    const canvas = canvasRef.current;
    // mobilde gizlenen kareler için çalışmaz
    if (!canvas || !canvas.offsetParent || prefersReducedMotion()) {
      setRevealed(true);
      return;
    }

    let raf = 0;
    let timer = 0;
    let cancelled = false;

    const start = () => {
      if (cancelled) return;
      const ctx = canvas.getContext("2d");
      ctx.font = `${FONT_SIZE}px monospace`;
      const cellW = Math.ceil(ctx.measureText("M").width);
      const cellH = FONT_SIZE;
      const rows = Math.round(COLUMNS * (5 / 4) * (cellW / cellH));

      // canvas ekrandaki boyuttan büyük olmaz, gereksiz piksel boyanmaz
      const scale = Math.min(
        DPR,
        (canvas.clientWidth * window.devicePixelRatio) / (COLUMNS * cellW),
      );
      const atlas = glyphAtlas(cellW, cellH, scale);
      canvas.width = Math.ceil(COLUMNS * cellW * scale);
      canvas.height = Math.ceil(rows * cellH * scale);
      ctx.scale(scale, scale);

      const boxWidth = COLUMNS * cellW;
      const boxHeight = rows * cellH;
      const { cells, colors } = toCells(img, rows);
      const order = shuffle(
        cells.flatMap((cell, i) => (cell === EMPTY_CELL ? [] : [i])),
      );
      const total = order.length;
      const scramble = new Array(cells.length).fill(0);
      const begin = performance.now();
      const tiny = document.createElement("canvas");
      const tinyCtx = tiny.getContext("2d");
      // eşik açıldıktan sonra her kare kendi anında fotoğrafa döner
      const hold = Math.random() * REVEAL_SPREAD_MS;
      const shared = gate ?? { settled: 0, openAt: 0, after: 1 };
      let appeared = 0;
      let counted = false;
      let bridging = false;
      let colored = 0;
      let resolveStep = -1;
      // kareler aynı anda karışmasın: her biri kendi fazında tıklar
      let lastScramble = begin + Math.random() * SCRAMBLE_SPEED_MS;

      const draw = (index, char) => {
        const col = index % COLUMNS;
        const row = Math.floor(index / COLUMNS);
        // canvas saydam: karakterler doğrudan sayfa zemininin üstüne basılır
        ctx.clearRect(col * cellW, row * cellH, cellW, cellH);
        ctx.drawImage(
          atlas,
          GLYPHS.indexOf(char) * cellW * scale,
          0,
          cellW * scale,
          cellH * scale,
          col * cellW,
          row * cellH,
          cellW,
          cellH,
        );
      };

      const paint = (index) => {
        const col = index % COLUMNS;
        const row = Math.floor(index / COLUMNS);
        ctx.fillStyle = colors[index];
        ctx.fillRect(col * cellW, row * cellH, cellW, cellH);
      };

      const resolve = (scale) => {
        const rect = containRect(img, boxWidth, boxHeight);
        const pixel = cellH / scale;
        tiny.width = Math.max(1, Math.round(rect.width / pixel));
        tiny.height = Math.max(1, Math.round(rect.height / pixel));
        tinyCtx.drawImage(img, 0, 0, tiny.width, tiny.height);
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, boxWidth, boxHeight);
        ctx.drawImage(tiny, rect.x, rect.y, rect.width, rect.height);
      };

      // true dönerse köprü bitmiştir
      const bridge = (elapsed) => {
        const target = Math.min(total, Math.floor((elapsed / COLOR_MS) * total));
        for (; colored < target; colored++) paint(order[total - 1 - colored]);

        if (elapsed < COLOR_MS) return false;
        const step = Math.floor((elapsed - COLOR_MS) / RESOLVE_STEP_MS);
        if (step >= RESOLVE_SCALES.length) return true;
        if (step !== resolveStep) {
          resolveStep = step;
          resolve(RESOLVE_SCALES[step]);
        }
        return false;
      };

      const tick = (now) => {
        const target = Math.min(
          total,
          Math.floor((now - begin) / CELL_APPEAR_MS),
        );

        for (; appeared < target; appeared++) {
          const index = order[appeared];
          if (cells[index] < DENSE_FROM) {
            draw(index, CHARS[cells[index]]);
          } else {
            draw(index, randomDense());
            scramble[index] = SCRAMBLE_COUNT;
          }
        }

        if (now - lastScramble >= SCRAMBLE_SPEED_MS) {
          lastScramble = now;
          scramble.forEach((left, index) => {
            if (!left) return;
            scramble[index] = left - 1;
            if (left > 1) return draw(index, randomDense());
            draw(index, CHARS[cells[index]]);
          });
        }

        // karakterler çizildiği an sayılır: kalan scramble köprüde zaten kesilir,
        // her kare kendi scramble'ını bitirmeden kapıyı açmasın (LCP için)
        if (appeared >= total && !counted) {
          counted = true;
          shared.settled++;
        }
        if (shared.settled >= shared.after) shared.openAt ||= now;

        const bridgeAt = shared.openAt + hold;
        if (shared.openAt && now >= bridgeAt) {
          if (!bridging) {
            // ASCII'si bitmemiş kare de burada kesilir: karakter çizimi durur
            bridging = true;
            appeared = total;
            scramble.fill(0);
          }
          if (bridge(now - bridgeAt)) {
            setRevealed(true);
            return;
          }
        }

        raf = requestAnimationFrame(tick);
      };

      raf = requestAnimationFrame(tick);
    };

    // örnekleme ve canvas kurulumu da kendi gecikmesinde: açılışta tek yığın olmaz
    img.decode().then(
      () => {
        if (!cancelled) timer = setTimeout(start, delay);
      },
      () => { if (!cancelled) setRevealed(true); },
    );

    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [delay, gate]);

  return (
    <div className={`${styles.frame} ${className}`.trim()} style={style}>
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        className={styles.img}
        data-revealed={revealed}
        decoding="async"
      />
      {!revealed && <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />}
    </div>
  );
}
