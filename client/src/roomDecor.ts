import Phaser from "phaser";

type RoomKind = number | "boss" | undefined;

type FlickerLight = {
  sprite: Phaser.GameObjects.Image;
  baseScale: number;
  baseAlpha: number;
  phase: number;
  speed: number;
  kind: "top" | "side";
  warmTint: number;
};

const SOFT_GLOW_KEY = "env-soft-torch-glow";
const WALL_LAMP_KEY = "env-wall-lamp";
const ROOM1_DECALS_KEY = "env-room1-decals";
const ROOM2_DECALS_KEY = "env-room2-decals";
const ROOM3_DECALS_KEY = "env-room3-decals";
const BOSS_DECALS_KEY = "env-boss-floor-decals";

const BOOK_SPINES = ["#533b40", "#3d4861", "#635037", "#48524c"] as const;

function drawPixelRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function drawIrregularPuddleLobe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation: number,
  color: string,
  seed: number
): void {
  ctx.fillStyle = color;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const extent = Math.ceil(Math.max(rx, ry) + 4);

  for (let py = Math.floor(cy - extent); py <= Math.ceil(cy + extent); py++) {
    for (let px = Math.floor(cx - extent); px <= Math.ceil(cx + extent); px++) {
      const dxWorld = px - cx;
      const dyWorld = py - cy;
      const lx = (dxWorld * cos + dyWorld * sin) / rx;
      const ly = (-dxWorld * sin + dyWorld * cos) / ry;
      const wobble =
        0.22 * Math.sin(px * 0.55 + py * 0.28 + seed) +
        0.16 * Math.cos(py * 0.61 - px * 0.21 + seed * 1.9);
      if (lx * lx + ly * ly <= 1 + wobble) {
        ctx.fillRect(px, py, 1, 1);
      }
    }
  }
}

type PuddlePart = readonly [number, number, number, number, number, number];

function drawVisibleWaterPuddle(
  ctx: CanvasRenderingContext2D,
  parts: ReadonlyArray<PuddlePart>,
  droplets: ReadonlyArray<readonly [number, number]>,
  ripples: ReadonlyArray<readonly [number, number, number]>,
  options?: {
    dampAlpha?: number;
    rimColor?: string;
    fillColor?: string;
    sheenColor?: string;
    rippleColor?: string;
    glintColor?: string;
  }
): void {
  const dampAlpha = options?.dampAlpha ?? 0.2;
  const rimColor = options?.rimColor ?? "rgba(14, 26, 46, 0.84)";
  const fillColor = options?.fillColor ?? "rgba(30, 58, 96, 0.86)";
  const sheenColor = options?.sheenColor ?? "rgba(54, 96, 146, 0.72)";
  const rippleColor = options?.rippleColor ?? "rgba(128, 178, 224, 0.68)";
  const glintColor = options?.glintColor ?? "rgba(176, 212, 245, 0.55)";

  for (const [cx, cy, rx, ry, rot, seed] of parts) {
    drawIrregularPuddleLobe(
      ctx,
      cx,
      cy,
      rx + 2,
      ry + 1.8,
      rot,
      `rgba(10, 14, 24, ${dampAlpha})`,
      seed
    );
  }
  for (const [cx, cy, rx, ry, rot, seed] of parts) {
    drawIrregularPuddleLobe(ctx, cx, cy, rx + 1, ry + 0.9, rot, rimColor, seed);
  }
  for (const [cx, cy, rx, ry, rot, seed] of parts) {
    drawIrregularPuddleLobe(ctx, cx, cy, rx, ry, rot, fillColor, seed);
  }

  for (let i = 0; i < parts.length; i++) {
    const [cx, cy, rx, ry, rot, seed] = parts[i];
    if (rx < 7 && ry < 7) continue;
    drawIrregularPuddleLobe(
      ctx,
      cx - 1,
      cy - 0.5,
      Math.max(2, rx * 0.58),
      Math.max(1.5, ry * 0.52),
      rot,
      sheenColor,
      seed + 0.9
    );
    drawPixelRect(ctx, cx - rx * 0.3, cy - ry * 0.25, 3, 1, glintColor);
    drawPixelRect(ctx, cx + rx * 0.14, cy + ry * 0.12, 2, 1, glintColor);
  }

  for (const [rx, ry, len] of ripples) {
    drawPixelRect(ctx, rx, ry, len, 1, rippleColor);
    if (len >= 6) {
      drawPixelRect(ctx, rx + 2, ry + 2, Math.max(2, len - 4), 1, glintColor);
    }
  }

  for (const [dx, dy] of droplets) {
    drawPixelRect(ctx, dx - 1, dy, 4, 2, rimColor);
    drawPixelRect(ctx, dx, dy, 2, 1, fillColor);
    drawPixelRect(ctx, dx, dy, 1, 1, rippleColor);
  }
}

function drawJaggedCrack(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<readonly [number, number]>,
  alpha = 0.28
): void {
  if (points.length < 2) return;
  const crackColor = `rgba(10, 13, 22, ${alpha})`;
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = Math.round(x0 + (x1 - x0) * t);
      const py = Math.round(y0 + (y1 - y0) * t);
      drawPixelRect(ctx, px, py, 1, 1, crackColor);
    }
  }
}

/** Larger (13 art-px deep) flush broken horizontal shelf with two book tiers and ragged breaks. */
function drawLargeBrokenHorizontalShelf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  bottomWall: boolean,
  seed: number,
  dampMood = false
): void {
  const depth = 13;
  const breakStart = Math.floor(width * (0.4 + (seed % 3) * 0.08));
  const breakGap = dampMood ? 9 + (seed % 4) : 6 + (seed % 4);
  const rightLen = Math.max(0, width - breakStart - breakGap);
  const plank = dampMood ? "#3e302a" : "#533c2e";
  const highlight = dampMood ? "#524038" : "#6b4f3d";
  const shadow = dampMood ? "#261d19" : "#32241c";
  const back = dampMood ? "#151214" : "#1c1512";

  drawPixelRect(
    ctx,
    x + 1,
    bottomWall ? y - 1 : y + depth,
    width - 2,
    1,
    "rgba(10, 13, 22, 0.28)"
  );

  // Left section
  drawPixelRect(ctx, x, y, breakStart, depth, "#0c0e17");
  drawPixelRect(ctx, x + 1, y + 1, Math.max(0, breakStart - 2), depth - 2, back);
  drawPixelRect(
    ctx,
    x + 1,
    bottomWall ? y + 1 : y + depth - 2,
    Math.max(0, breakStart - 2),
    1,
    highlight
  );
  drawPixelRect(ctx, x + 1, y + 6, Math.max(0, breakStart - 2), 1, plank);
  drawPixelRect(
    ctx,
    x + 1,
    bottomWall ? y + depth - 2 : y + 1,
    Math.max(0, breakStart - 2),
    1,
    shadow
  );
  drawPixelRect(ctx, x + 1, y + 1, 2, depth - 2, plank);

  if (breakStart > 8) {
    drawPixelRect(ctx, x + breakStart - 2, y + 3, 3, 2, plank);
    drawPixelRect(ctx, x + breakStart - 1, y + 8, 2, 3, shadow);
    if (seed % 2 === 0 && breakStart > 16) {
      drawPixelRect(ctx, x + 10, y + 2, 1, 4, plank);
      drawPixelRect(ctx, x + 11, y + 7, 1, 4, shadow);
    }
    for (let bx = x + 4; bx < x + breakStart - 3; bx += 3) {
      if ((bx * 3 + seed) % 7 < (dampMood ? 5 : 3)) continue;
      const spine = BOOK_SPINES[(bx + seed) % BOOK_SPINES.length];
      if ((bx + seed) % 4 === 0) {
        drawPixelRect(ctx, bx, y + 2, 2, 2, spine);
        drawPixelRect(ctx, bx + 1, y + 4, 2, 2, spine);
      } else {
        drawPixelRect(ctx, bx, y + 2, 2, 4, spine);
      }
      if ((bx + seed) % 3 !== 0) {
        const lowerSpine = BOOK_SPINES[(bx + seed + 2) % BOOK_SPINES.length];
        drawPixelRect(ctx, bx, y + 7, 2, 4, lowerSpine);
      }
    }
  }

  // Right broken section
  if (rightLen >= 10) {
    const rx = x + breakStart + breakGap;
    const shiftY = seed % 2 === 0 ? 1 : 0;
    drawPixelRect(ctx, rx, y + shiftY, rightLen, depth - shiftY, "#0c0e17");
    drawPixelRect(
      ctx,
      rx + 1,
      y + 1 + shiftY,
      rightLen - 2,
      Math.max(4, depth - 2 - shiftY),
      back
    );
    drawPixelRect(
      ctx,
      rx + 1,
      bottomWall ? y + 1 + shiftY : y + depth - 2,
      rightLen - 2,
      1,
      plank
    );
    drawPixelRect(ctx, rx + 1, y + 6, rightLen - 2, 1, shadow);
    drawPixelRect(ctx, rx + rightLen - 3, y + 1 + shiftY, 2, depth - 2 - shiftY, plank);
    drawPixelRect(ctx, rx - 1, y + 4, 2, 3, shadow);

    for (let bx = rx + 2; bx < rx + rightLen - 4; bx += 3) {
      if ((bx + seed * 2) % 6 < (dampMood ? 4 : 3)) continue;
      const spine = BOOK_SPINES[(bx + seed + 1) % BOOK_SPINES.length];
      drawPixelRect(ctx, bx, y + 2 + shiftY, 2, 4, spine);
      if ((bx + seed) % 2 === 0) {
        drawPixelRect(ctx, bx + 1, y + 7, 2, 3, BOOK_SPINES[(bx + 3) % BOOK_SPINES.length]);
      }
    }
  }
}

/** Larger (13 art-px deep) flush broken vertical shelf along left/right walls. */
function drawLargeBrokenVerticalShelf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  rightWall: boolean,
  seed: number,
  dampMood = false
): void {
  const depth = 13;
  const breakStart = Math.floor(height * (0.4 + (seed % 3) * 0.08));
  const breakGap = dampMood ? 9 + (seed % 4) : 6 + (seed % 4);
  const bottomLen = Math.max(0, height - breakStart - breakGap);
  const plank = dampMood ? "#3e302a" : "#533c2e";
  const highlight = dampMood ? "#524038" : "#6b4f3d";
  const shadow = dampMood ? "#261d19" : "#32241c";
  const back = dampMood ? "#151214" : "#1c1512";

  drawPixelRect(
    ctx,
    rightWall ? x - 1 : x + depth,
    y + 1,
    1,
    height - 2,
    "rgba(10, 13, 22, 0.28)"
  );

  // Upper chunk
  drawPixelRect(ctx, x, y, depth, breakStart, "#0c0e17");
  drawPixelRect(ctx, x + 1, y + 1, depth - 2, Math.max(0, breakStart - 2), back);
  drawPixelRect(
    ctx,
    rightWall ? x + 1 : x + depth - 2,
    y + 1,
    1,
    Math.max(0, breakStart - 2),
    highlight
  );
  drawPixelRect(ctx, x + 6, y + 1, 1, Math.max(0, breakStart - 2), plank);
  drawPixelRect(
    ctx,
    rightWall ? x + depth - 2 : x + 1,
    y + 1,
    1,
    Math.max(0, breakStart - 2),
    shadow
  );
  drawPixelRect(ctx, x + 1, y + 1, depth - 2, 2, plank);

  if (breakStart > 8) {
    drawPixelRect(ctx, x + 3, y + breakStart - 2, 3, 3, plank);
    drawPixelRect(ctx, x + 8, y + breakStart - 1, 3, 2, shadow);
    for (let by = y + 4; by < y + breakStart - 3; by += 3) {
      if ((by * 3 + seed) % 7 < (dampMood ? 5 : 3)) continue;
      const spine = BOOK_SPINES[(by + seed) % BOOK_SPINES.length];
      if ((by + seed) % 4 === 0) {
        drawPixelRect(ctx, x + 2, by, 2, 2, spine);
        drawPixelRect(ctx, x + 4, by + 1, 2, 2, spine);
      } else {
        drawPixelRect(ctx, x + 2, by, 4, 2, spine);
      }
      if ((by + seed) % 3 !== 0) {
        drawPixelRect(
          ctx,
          x + 7,
          by,
          4,
          2,
          BOOK_SPINES[(by + seed + 2) % BOOK_SPINES.length]
        );
      }
    }
  }

  // Lower chunk
  if (bottomLen >= 10) {
    const by0 = y + breakStart + breakGap;
    const shiftX = seed % 2 === 0 ? (rightWall ? 1 : 0) : 0;
    drawPixelRect(ctx, x + shiftX, by0, depth - shiftX, bottomLen, "#0c0e17");
    drawPixelRect(
      ctx,
      x + 1 + shiftX,
      by0 + 1,
      Math.max(4, depth - 2 - shiftX),
      bottomLen - 2,
      back
    );
    drawPixelRect(
      ctx,
      rightWall ? x + 1 + shiftX : x + depth - 2,
      by0 + 1,
      1,
      bottomLen - 2,
      plank
    );
    drawPixelRect(ctx, x + 6, by0 + 1, 1, bottomLen - 2, shadow);
    drawPixelRect(
      ctx,
      x + 1 + shiftX,
      by0 + bottomLen - 3,
      Math.max(4, depth - 2 - shiftX),
      2,
      plank
    );
    drawPixelRect(ctx, x + 4, by0 - 1, 3, 2, shadow);

    for (let by = by0 + 2; by < by0 + bottomLen - 4; by += 3) {
      if ((by + seed * 2) % 6 < (dampMood ? 4 : 3)) continue;
      const spine = BOOK_SPINES[(by + seed + 1) % BOOK_SPINES.length];
      drawPixelRect(ctx, x + 2 + shiftX, by, 4, 2, spine);
      if ((by + seed) % 2 === 0) {
        drawPixelRect(ctx, x + 7, by + 1, 3, 2, BOOK_SPINES[(by + 3) % BOOK_SPINES.length]);
      }
    }
  }
}

/** Intact symmetrical shelves for the Boss Room sanctum (unbroken wood, full orderly book rows). */
function drawIntactHorizontalShelf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  bottomWall: boolean
): void {
  const depth = 11;
  drawPixelRect(
    ctx,
    x + 1,
    bottomWall ? y - 1 : y + depth,
    width - 2,
    1,
    "rgba(10, 13, 22, 0.34)"
  );
  drawPixelRect(ctx, x, y, width, depth, "#0c0e17");
  drawPixelRect(ctx, x + 1, y + 1, width - 2, depth - 2, "#1c1512");
  drawPixelRect(ctx, x + 1, y + 1, width - 2, 1, "#3b2a21");
  drawPixelRect(ctx, x + 1, y + depth - 2, width - 2, 1, "#3b2a21");
  drawPixelRect(
    ctx,
    x + 1,
    bottomWall ? y + 1 : y + depth - 2,
    width - 2,
    1,
    "#705440"
  );
  drawPixelRect(ctx, x + 1, y + 5, width - 2, 1, "#573f30");
  drawPixelRect(ctx, x + 1, y + 1, 2, depth - 2, "#573f30");
  drawPixelRect(ctx, x + width - 3, y + 1, 2, depth - 2, "#573f30");

  for (let bx = x + 3; bx < x + width - 3; bx += 3) {
    const spineTop = BOOK_SPINES[bx % BOOK_SPINES.length];
    const spineBot = BOOK_SPINES[(bx + 2) % BOOK_SPINES.length];
    drawPixelRect(ctx, bx, y + 2, 2, 3, spineTop);
    drawPixelRect(ctx, bx, y + 6, 2, 3, spineBot);
  }
}

function drawIntactVerticalShelf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  rightWall: boolean
): void {
  const depth = 11;
  drawPixelRect(
    ctx,
    rightWall ? x - 1 : x + depth,
    y + 1,
    1,
    height - 2,
    "rgba(10, 13, 22, 0.34)"
  );
  drawPixelRect(ctx, x, y, depth, height, "#0c0e17");
  drawPixelRect(ctx, x + 1, y + 1, depth - 2, height - 2, "#1c1512");
  drawPixelRect(ctx, x + 1, y + 1, 1, height - 2, "#3b2a21");
  drawPixelRect(ctx, x + depth - 2, y + 1, 1, height - 2, "#3b2a21");
  drawPixelRect(
    ctx,
    rightWall ? x + 1 : x + depth - 2,
    y + 1,
    1,
    height - 2,
    "#705440"
  );
  drawPixelRect(ctx, x + 5, y + 1, 1, height - 2, "#573f30");
  drawPixelRect(ctx, x + 1, y + 1, depth - 2, 2, "#573f30");
  drawPixelRect(ctx, x + 1, y + height - 3, depth - 2, 2, "#573f30");

  for (let by = y + 3; by < y + height - 3; by += 3) {
    const spineA = BOOK_SPINES[by % BOOK_SPINES.length];
    const spineB = BOOK_SPINES[(by + 2) % BOOK_SPINES.length];
    drawPixelRect(ctx, x + 2, by, 3, 2, spineA);
    drawPixelRect(ctx, x + 6, by, 3, 2, spineB);
  }
}

function drawPageCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  seed: number,
  wet = false
): void {
  const count = 2 + (seed % 2);
  for (let i = 0; i < count; i++) {
    const ox = Math.round(Math.cos(i * 2.4 + seed) * (3 + (i % 2) * 2));
    const oy = Math.round(Math.sin(i * 2.0 + seed * 0.8) * (2 + (i % 2) * 1.5));
    const horizontal = (i + seed) % 2 === 0;
    const w = horizontal ? 6 : 5;
    const h = horizontal ? 5 : 6;
    const x = cx + ox;
    const y = cy + oy;

    const fill = wet ? "rgba(148, 162, 178, 0.60)" : "rgba(196, 186, 166, 0.72)";
    const edgeHi = wet ? "rgba(176, 194, 214, 0.66)" : "rgba(222, 214, 198, 0.78)";
    const fold = wet ? "#798796" : "#9e937d";
    const ink = wet ? "rgba(44, 58, 76, 0.58)" : "rgba(68, 56, 44, 0.62)";

    // Subtle 1px contact line under sheet (never thick block shadow)
    drawPixelRect(
      ctx,
      x + 1,
      y + h,
      w - 1,
      1,
      wet ? "rgba(74, 116, 162, 0.36)" : "rgba(10, 13, 22, 0.16)"
    );

    // Thin paper body with missing top-right corner pixel (dog-ear silhouette)
    drawPixelRect(ctx, x, y, w - 1, 1, edgeHi);
    drawPixelRect(ctx, x, y + 1, w, h - 1, fill);
    drawPixelRect(ctx, x, y + 1, 1, h - 1, edgeHi);
    // Folded dog-ear triangle inside top-right corner
    drawPixelRect(ctx, x + w - 2, y + 1, 1, 1, fold);
    // Two thin written ink lines on the page
    drawPixelRect(ctx, x + 1, y + 2, 3, 1, ink);
    drawPixelRect(ctx, x + 1, y + 4, 2, 1, ink);
  }
}

function drawCollapsedShelfWreck(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  horizontal: boolean,
  seed: number
): void {
  const plank = "#382c27";
  const darkPlank = "#241b19";
  const outline = "#0c0e17";
  if (horizontal) {
    drawPixelRect(ctx, x, y, 28, 7, outline);
    drawPixelRect(ctx, x + 1, y + 1, 26, 5, darkPlank);
    drawPixelRect(ctx, x + 2, y + 1, 12, 2, plank);
    drawPixelRect(ctx, x + 14, y + 3, 15, 4, outline);
    drawPixelRect(ctx, x + 15, y + 4, 13, 2, plank);
    drawPixelRect(ctx, x + 6, y + 2, 4, 3, BOOK_SPINES[seed % BOOK_SPINES.length]);
    drawPixelRect(ctx, x + 20, y + 1, 3, 3, "#3d4861");
  } else {
    drawPixelRect(ctx, x, y, 7, 28, outline);
    drawPixelRect(ctx, x + 1, y + 1, 5, 26, darkPlank);
    drawPixelRect(ctx, x + 1, y + 2, 2, 12, plank);
    drawPixelRect(ctx, x + 3, y + 14, 4, 15, outline);
    drawPixelRect(ctx, x + 4, y + 15, 2, 13, plank);
    drawPixelRect(ctx, x + 2, y + 7, 3, 4, BOOK_SPINES[seed % BOOK_SPINES.length]);
  }
}

/** Larger (10x13 art-px) wall-adjacent memory jars for Rooms 2 and 3 (non-interactive). */
function drawMemoryJar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  state: "glowing" | "cracked-dim" | "shattered"
): void {
  if (state === "glowing") {
    drawIrregularPuddleLobe(
      ctx,
      x + 5,
      y + 7,
      10,
      8.5,
      0.2,
      "rgba(168, 122, 236, 0.24)",
      x + y
    );
    drawPixelRect(ctx, x + 2, y, 6, 2, "#0c0e17");
    drawPixelRect(ctx, x + 3, y + 1, 4, 1, "#6b5539");
    drawPixelRect(ctx, x + 1, y + 2, 8, 10, "#0c0e17");
    drawPixelRect(ctx, x, y + 4, 10, 7, "#0c0e17");
    drawPixelRect(ctx, x + 2, y + 3, 6, 8, "#25344d");
    drawPixelRect(ctx, x + 1, y + 5, 8, 5, "#2f4363");
    // Bright lavender-amethyst core inside curved glass
    drawPixelRect(ctx, x + 2, y + 5, 6, 4, "#926ad1");
    drawPixelRect(ctx, x + 3, y + 4, 4, 5, "#c4a3f7");
    drawPixelRect(ctx, x + 4, y + 5, 2, 3, "#efe2ff");
    drawPixelRect(ctx, x + 2, y + 4, 1, 4, "#7ea0c9");
  } else if (state === "cracked-dim") {
    drawIrregularPuddleLobe(
      ctx,
      x + 5,
      y + 7,
      7.5,
      6.5,
      0.25,
      "rgba(128, 92, 184, 0.14)",
      x + y
    );
    drawPixelRect(ctx, x + 2, y + 1, 6, 2, "#0c0e17");
    drawPixelRect(ctx, x + 1, y + 3, 8, 9, "#0c0e17");
    drawPixelRect(ctx, x, y + 5, 10, 6, "#0c0e17");
    drawPixelRect(ctx, x + 2, y + 4, 6, 7, "#1d293b");
    // Jagged dark crack & fading violet ember
    drawPixelRect(ctx, x + 4, y + 4, 1, 4, "#0c0e17");
    drawPixelRect(ctx, x + 5, y + 6, 2, 1, "#0c0e17");
    drawPixelRect(ctx, x + 2, y + 7, 3, 2, "#7557a8");
    drawPixelRect(ctx, x + 10, y + 10, 3, 2, "#3a4c63");
  } else {
    // Shattered jar base & spilled dark glass shards
    drawPixelRect(ctx, x + 1, y + 7, 7, 5, "#0c0e17");
    drawPixelRect(ctx, x + 2, y + 8, 5, 3, "#243147");
    drawPixelRect(ctx, x + 3, y + 7, 2, 1, "#3b4e68");
    drawPixelRect(ctx, x + 9, y + 10, 3, 2, "#3a4c63");
    drawPixelRect(ctx, x - 3, y + 9, 2, 2, "#3a4c63");
    drawPixelRect(ctx, x + 5, y + 12, 3, 1, "#2a384d");
  }
}

/** One large glowing vessel resting on a dry plinth against the Boss Room top wall (no labels). */
function drawSanctumGrandJar(ctx: CanvasRenderingContext2D, cx: number, topY: number): void {
  // Dry stone plinth separating the vessel cleanly from the outer wall water
  drawPixelRect(ctx, cx - 18, topY - 1, 36, 27, "#0c0e17");
  drawPixelRect(ctx, cx - 17, topY, 34, 25, "#1f263a");
  drawPixelRect(ctx, cx - 15, topY + 2, 30, 21, "#2a334c");
  drawPixelRect(ctx, cx - 15, topY + 21, 30, 2, "#3f4c6e");

  // Wide atmospheric amethyst-and-gold glow halo
  drawIrregularPuddleLobe(
    ctx,
    cx,
    topY + 13,
    18,
    14,
    0,
    "rgba(176, 130, 244, 0.28)",
    9.1
  );

  // Ornate vessel silhouette (18x22 art px)
  const vx = cx - 9;
  const vy = topY + 1;
  drawPixelRect(ctx, vx + 4, vy, 10, 3, "#0c0e17");
  drawPixelRect(ctx, vx + 5, vy + 1, 8, 2, "#8f6f40");
  drawPixelRect(ctx, vx + 2, vy + 3, 14, 17, "#0c0e17");
  drawPixelRect(ctx, vx, vy + 6, 18, 11, "#0c0e17");
  drawPixelRect(ctx, vx + 3, vy + 4, 12, 15, "#283954");
  drawPixelRect(ctx, vx + 1, vy + 7, 16, 9, "#324869");
  // Luminous echo core & warm gold-white center
  drawPixelRect(ctx, vx + 3, vy + 7, 12, 8, "#8c61cf");
  drawPixelRect(ctx, vx + 5, vy + 6, 8, 9, "#bd99f7");
  drawPixelRect(ctx, vx + 7, vy + 8, 4, 5, "#ffe49e");
  drawPixelRect(ctx, vx + 8, vy + 9, 2, 3, "#ffffff");
  // Curved glass highlights & bronze base collar
  drawPixelRect(ctx, vx + 2, vy + 7, 1, 6, "#8db4de");
  drawPixelRect(ctx, vx + 4, vy + 18, 10, 2, "#7d6037");
}

export class RoomDecorManager {
  private readonly lights: FlickerLight[] = [];
  private readonly wallLamps: Phaser.GameObjects.Image[] = [];
  private readonly room1Objects: Phaser.GameObjects.Image[] = [];
  private readonly room2Objects: Phaser.GameObjects.Image[] = [];
  private readonly room3Objects: Phaser.GameObjects.Image[] = [];
  private readonly bossObjects: Phaser.GameObjects.Image[] = [];
  private activeRoom: RoomKind = undefined;
  private roomLightAlphaScale = 1;

  constructor(scene: Phaser.Scene) {
    this.ensureTextures(scene);
    this.createSharedLightingAndLamps(scene);
    this.createRoomDecalLayers(scene);
    this.setRoom(1);
  }

  private ensureTextures(scene: Phaser.Scene): void {
    if (!scene.textures.exists(SOFT_GLOW_KEY)) {
      const glowTex = scene.textures.createCanvas(SOFT_GLOW_KEY, 160, 160);
      if (glowTex) {
        const ctx = glowTex.getContext();
        const grad = ctx.createRadialGradient(80, 80, 0, 80, 80, 80);
        grad.addColorStop(0.0, "rgba(255, 206, 128, 0.56)");
        grad.addColorStop(0.24, "rgba(235, 146, 58, 0.32)");
        grad.addColorStop(0.54, "rgba(182, 92, 32, 0.13)");
        grad.addColorStop(0.82, "rgba(128, 56, 20, 0.04)");
        grad.addColorStop(1.0, "rgba(128, 56, 20, 0)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 160, 160);
        glowTex.setFilter(Phaser.Textures.FilterMode.LINEAR);
        glowTex.refresh();
      }
    }

    if (!scene.textures.exists(WALL_LAMP_KEY)) {
      const lampTex = scene.textures.createCanvas(WALL_LAMP_KEY, 16, 16);
      if (lampTex) {
        const ctx = lampTex.getContext();
        ctx.imageSmoothingEnabled = false;
        drawPixelRect(ctx, 5, 2, 6, 11, "#0c0e17");
        drawPixelRect(ctx, 4, 4, 8, 7, "#0c0e17");
        drawPixelRect(ctx, 6, 3, 4, 9, "#3a445e");
        drawPixelRect(ctx, 5, 5, 6, 5, "#556282");
        drawPixelRect(ctx, 7, 10, 2, 2, "#2a334b");
        drawPixelRect(ctx, 6, 6, 4, 3, "#d98938");
        drawPixelRect(ctx, 7, 6, 2, 2, "#ffd478");
        lampTex.setFilter(Phaser.Textures.FilterMode.NEAREST);
        lampTex.refresh();
      }
    }

    // Room 1: Dry Archive — larger flush broken shelves + faint clustered fallen pages
    if (!scene.textures.exists(ROOM1_DECALS_KEY)) {
      const r1Tex = scene.textures.createCanvas(ROOM1_DECALS_KEY, 400, 300);
      if (r1Tex) {
        const ctx = r1Tex.getContext();
        ctx.imageSmoothingEnabled = false;

        drawLargeBrokenHorizontalShelf(ctx, 26, 10, 42, false, 1);
        drawLargeBrokenHorizontalShelf(ctx, 96, 10, 48, false, 2);
        drawLargeBrokenHorizontalShelf(ctx, 176, 10, 48, false, 3);
        drawLargeBrokenHorizontalShelf(ctx, 256, 10, 48, false, 4);
        drawLargeBrokenHorizontalShelf(ctx, 334, 10, 38, false, 5);

        drawLargeBrokenHorizontalShelf(ctx, 26, 277, 42, true, 6);
        drawLargeBrokenHorizontalShelf(ctx, 96, 277, 48, true, 7);
        drawLargeBrokenHorizontalShelf(ctx, 176, 277, 48, true, 8);
        drawLargeBrokenHorizontalShelf(ctx, 256, 277, 48, true, 9);
        drawLargeBrokenHorizontalShelf(ctx, 334, 277, 38, true, 10);

        drawLargeBrokenVerticalShelf(ctx, 10, 26, 34, false, 1);
        drawLargeBrokenVerticalShelf(ctx, 10, 84, 50, false, 2);
        drawLargeBrokenVerticalShelf(ctx, 10, 166, 50, false, 3);
        drawLargeBrokenVerticalShelf(ctx, 10, 242, 34, false, 4);

        drawLargeBrokenVerticalShelf(ctx, 377, 26, 34, true, 5);
        drawLargeBrokenVerticalShelf(ctx, 377, 84, 36, true, 6);
        drawLargeBrokenVerticalShelf(ctx, 377, 180, 36, true, 7);
        drawLargeBrokenVerticalShelf(ctx, 377, 242, 34, true, 8);

        const pageClusters: ReadonlyArray<readonly [number, number, number]> = [
          [46, 28, 1],
          [118, 27, 2],
          [202, 26, 3],
          [282, 28, 4],
          [28, 44, 5],
          [30, 108, 6],
          [29, 194, 7],
          [30, 258, 8],
          [366, 46, 9],
          [365, 104, 10],
          [365, 196, 11],
          [368, 258, 12],
          [52, 270, 13],
          [124, 270, 14],
          [206, 271, 15],
          [286, 270, 16],
        ];
        for (const [cx, cy, seed] of pageClusters) {
          drawPageCluster(ctx, cx, cy, seed, false);
        }

        drawJaggedCrack(
          ctx,
          [
            [62, 36],
            [70, 42],
            [77, 40],
          ],
          0.26
        );
        drawJaggedCrack(
          ctx,
          [
            [330, 254],
            [338, 248],
            [345, 250],
          ],
          0.26
        );

        r1Tex.setFilter(Phaser.Textures.FilterMode.NEAREST);
        r1Tex.refresh();
      }
    }

    // Room 2: Flooding Archive — fewer shelves, visible rippled water puddles, larger glowing memory jars
    if (!scene.textures.exists(ROOM2_DECALS_KEY)) {
      const r2Tex = scene.textures.createCanvas(ROOM2_DECALS_KEY, 400, 300);
      if (r2Tex) {
        const ctx = r2Tex.getContext();
        ctx.imageSmoothingEnabled = false;

        drawVisibleWaterPuddle(
          ctx,
          [
            [42, 31, 14, 7, -0.2, 1.4],
            [60, 25, 9, 5, 0.35, 2.8],
            [29, 41, 7, 4.5, 0.55, 3.6],
          ],
          [
            [74, 30],
            [24, 54],
          ],
          [
            [37, 30, 9],
            [56, 25, 5],
          ]
        );
        drawVisibleWaterPuddle(
          ctx,
          [
            [348, 33, 14, 6.5, 0.25, 4.2],
            [366, 43, 8, 5.5, -0.3, 5.1],
            [332, 28, 6.5, 3.5, 0.1, 6.0],
          ],
          [[373, 53]],
          [
            [342, 32, 9],
            [362, 43, 5],
          ]
        );
        drawVisibleWaterPuddle(
          ctx,
          [
            [54, 267, 16, 7, 0.16, 2.2],
            [78, 273, 10, 5, -0.25, 3.7],
            [35, 261, 7, 4.5, 0.48, 4.9],
          ],
          [
            [94, 271],
            [36, 249],
          ],
          [
            [47, 266, 10],
            [74, 272, 6],
          ]
        );
        drawVisibleWaterPuddle(
          ctx,
          [
            [354, 256, 12, 9.5, 0.2, 5.5],
            [333, 267, 11, 5.5, -0.2, 6.3],
            [368, 238, 6, 7.5, 0.08, 7.2],
          ],
          [[318, 268]],
          [
            [347, 255, 8],
            [328, 266, 7],
          ]
        );
        drawVisibleWaterPuddle(
          ctx,
          [
            [27, 182, 8, 15, -0.1, 8.1],
            [37, 198, 6.5, 8, 0.35, 9.0],
          ],
          [[32, 162]],
          [
            [23, 180, 6],
            [34, 196, 5],
          ]
        );

        // Fewer damp broken shelves flush against walls
        drawLargeBrokenHorizontalShelf(ctx, 100, 10, 42, false, 3, true);
        drawLargeBrokenHorizontalShelf(ctx, 258, 10, 42, false, 6, true);
        drawLargeBrokenHorizontalShelf(ctx, 102, 277, 40, true, 5, true);
        drawLargeBrokenVerticalShelf(ctx, 10, 84, 46, false, 2, true);
        drawLargeBrokenVerticalShelf(ctx, 377, 182, 34, true, 7, true);

        const floatingPages: ReadonlyArray<readonly [number, number, number]> = [
          [56, 36, 2],
          [340, 42, 4],
          [66, 260, 6],
          [342, 250, 8],
          [34, 186, 10],
        ];
        for (const [fx, fy, seed] of floatingPages) {
          drawPageCluster(ctx, fx, fy, seed, true);
        }

        // Larger glowing memory jars flush against walls (clear of top bar, lamps & door)
        drawMemoryJar(ctx, 11, 38, "glowing");
        drawMemoryJar(ctx, 11, 196, "glowing");
        drawMemoryJar(ctx, 379, 38, "glowing");
        drawMemoryJar(ctx, 379, 248, "glowing");
        drawMemoryJar(ctx, 56, 11, "glowing");

        r2Tex.setFilter(Phaser.Textures.FilterMode.NEAREST);
        r2Tex.refresh();
      }
    }

    // Room 3: Drowned Archive — cold dimmer light, wide visible water with ripples, collapsed shelves, cracked large jars
    if (!scene.textures.exists(ROOM3_DECALS_KEY)) {
      const r3Tex = scene.textures.createCanvas(ROOM3_DECALS_KEY, 400, 300);
      if (r3Tex) {
        const ctx = r3Tex.getContext();
        ctx.imageSmoothingEnabled = false;

        const edgeWaterLobes: ReadonlyArray<PuddlePart> = [
          [52, 24, 34, 15, 0.08, 1.1],
          [116, 22, 38, 13, -0.06, 2.2],
          [192, 21, 42, 12, 0.05, 3.3],
          [268, 23, 38, 14, -0.07, 4.4],
          [342, 25, 34, 16, 0.1, 5.5],
          [28, 66, 18, 30, 0.12, 6.1],
          [26, 132, 17, 34, -0.09, 7.2],
          [29, 204, 19, 32, 0.08, 8.3],
          [34, 266, 24, 18, -0.14, 9.4],
          [94, 274, 38, 15, -0.06, 10.1],
          [176, 276, 44, 14, 0.05, 11.2],
          [258, 274, 42, 15, -0.08, 12.3],
          [340, 270, 36, 18, 0.1, 13.4],
          [368, 68, 18, 30, -0.12, 14.1],
          [368, 224, 19, 32, 0.11, 15.2],
        ];

        drawVisibleWaterPuddle(
          ctx,
          edgeWaterLobes,
          [
            [78, 42],
            [52, 106],
            [54, 234],
            [142, 254],
            [298, 252],
            [348, 212],
            [344, 94],
          ],
          [
            [48, 26, 10],
            [116, 22, 11],
            [196, 20, 12],
            [274, 24, 10],
            [338, 29, 9],
            [24, 88, 7],
            [25, 166, 8],
            [28, 228, 8],
            [92, 270, 12],
            [178, 272, 13],
            [264, 270, 12],
            [340, 266, 10],
            [364, 82, 8],
            [362, 226, 8],
          ],
          {
            dampAlpha: 0.22,
            rimColor: "rgba(12, 24, 44, 0.82)",
            fillColor: "rgba(24, 48, 84, 0.84)",
            sheenColor: "rgba(44, 80, 128, 0.68)",
            rippleColor: "rgba(124, 174, 222, 0.62)",
            glintColor: "rgba(168, 206, 242, 0.48)",
          }
        );

        drawCollapsedShelfWreck(ctx, 36, 13, true, 1);
        drawCollapsedShelfWreck(ctx, 182, 12, true, 2);
        drawCollapsedShelfWreck(ctx, 290, 14, true, 3);
        drawCollapsedShelfWreck(ctx, 42, 278, true, 4);
        drawCollapsedShelfWreck(ctx, 206, 277, true, 5);
        drawCollapsedShelfWreck(ctx, 13, 40, false, 6);
        drawCollapsedShelfWreck(ctx, 14, 184, false, 7);
        drawCollapsedShelfWreck(ctx, 378, 36, false, 8);
        drawCollapsedShelfWreck(ctx, 377, 194, false, 9);

        drawMemoryJar(ctx, 11, 104, "cracked-dim");
        drawMemoryJar(ctx, 11, 248, "shattered");
        drawMemoryJar(ctx, 132, 11, "shattered");
        drawMemoryJar(ctx, 248, 278, "cracked-dim");
        drawMemoryJar(ctx, 379, 90, "shattered");
        drawMemoryJar(ctx, 379, 246, "shattered");

        drawPageCluster(ctx, 46, 34, 3, true);
        drawPageCluster(ctx, 346, 258, 7, true);

        r3Tex.setFilter(Phaser.Textures.FilterMode.NEAREST);
        r3Tex.refresh();
      }
    }

    // Boss Room: Dry sanctum floor, water stopping in a clean outer-edge line, intact symmetrical shelves, one large top-wall jar
    if (!scene.textures.exists(BOSS_DECALS_KEY)) {
      const decalsTex = scene.textures.createCanvas(BOSS_DECALS_KEY, 400, 300);
      if (decalsTex) {
        const ctx = decalsTex.getContext();
        ctx.imageSmoothingEnabled = false;

        const drawOuterWaterBand = (
          x: number,
          y: number,
          w: number,
          h: number
        ) => {
          drawPixelRect(ctx, x, y, w, h, "rgba(24, 48, 84, 0.84)");
          drawPixelRect(ctx, x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2), "rgba(38, 72, 118, 0.56)");
        };

        // Top outer water band running cleanly across the top wall
        drawOuterWaterBand(10, 10, 380, 10);
        // Bottom outer water band
        drawOuterWaterBand(10, 280, 380, 10);
        // Left outer water band
        drawOuterWaterBand(10, 20, 10, 260);
        // Right outer water band (split cleanly around exit door y=124..176)
        drawOuterWaterBand(380, 20, 10, 104);
        drawOuterWaterBand(380, 176, 10, 104);

        // Highlights & ripples inside outer water strip
        for (const rx of [42, 118, 194, 258, 336]) {
          drawPixelRect(ctx, rx, 14, 14, 1, "rgba(130, 180, 226, 0.62)");
          drawPixelRect(ctx, rx + 4, 16, 8, 1, "rgba(176, 212, 245, 0.48)");
          drawPixelRect(ctx, rx, 284, 14, 1, "rgba(130, 180, 226, 0.62)");
          drawPixelRect(ctx, rx + 4, 286, 8, 1, "rgba(176, 212, 245, 0.48)");
        }
        for (const ry of [44, 104, 198, 254]) {
          drawPixelRect(ctx, 14, ry, 1, 12, "rgba(130, 180, 226, 0.6)");
          drawPixelRect(ctx, 385, ry, 1, 12, "rgba(130, 180, 226, 0.6)");
        }

        // Clean straight inner stopping line ("No water enters here")
        const meniscus = "rgba(166, 208, 244, 0.78)";
        const wardTint = "rgba(176, 136, 236, 0.30)";
        // Top clean edge straight across
        drawPixelRect(ctx, 20, 20, 360, 1, meniscus);
        drawPixelRect(ctx, 20, 21, 360, 1, wardTint);
        // Bottom clean edge
        drawPixelRect(ctx, 20, 279, 360, 1, meniscus);
        drawPixelRect(ctx, 20, 278, 360, 1, wardTint);
        // Left clean edge
        drawPixelRect(ctx, 20, 20, 1, 260, meniscus);
        drawPixelRect(ctx, 21, 20, 1, 260, wardTint);
        // Right clean edges & door returns
        drawPixelRect(ctx, 379, 20, 1, 104, meniscus);
        drawPixelRect(ctx, 378, 20, 1, 104, wardTint);
        drawPixelRect(ctx, 379, 176, 1, 104, meniscus);
        drawPixelRect(ctx, 378, 176, 1, 104, wardTint);
        drawPixelRect(ctx, 379, 124, 11, 1, meniscus);
        drawPixelRect(ctx, 379, 176, 11, 1, meniscus);

        // Intact symmetrical shelves just inside the clean outer water line
        for (const [sx, sw] of [
          [38, 32],
          [104, 44],
          [252, 44],
          [330, 32],
        ] as const) {
          drawIntactHorizontalShelf(ctx, sx, 22, sw, false);
          drawIntactHorizontalShelf(ctx, sx, 267, sw, true);
        }
        for (const [sy, sh] of [
          [30, 30],
          [82, 36],
          [182, 36],
          [240, 30],
        ] as const) {
          drawIntactVerticalShelf(ctx, 22, sy, sh, false);
          drawIntactVerticalShelf(ctx, 367, sy, sh, true);
        }

        // One large glowing memory jar centered on a dry plinth clear below the top HUD bar
        drawSanctumGrandJar(ctx, 200, 26);

        decalsTex.setFilter(Phaser.Textures.FilterMode.NEAREST);
        decalsTex.refresh();
      }
    }
  }

  private addLight(
    scene: Phaser.Scene,
    x: number,
    y: number,
    baseScale: number,
    baseAlpha: number,
    phase: number,
    speed: number,
    kind: "top" | "side",
    warmTint: number
  ): void {
    const sprite = scene.add
      .image(x, y, SOFT_GLOW_KEY)
      .setDepth(1.2)
      .setScale(baseScale)
      .setAlpha(baseAlpha)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(warmTint);

    this.lights.push({
      sprite,
      baseScale,
      baseAlpha,
      phase,
      speed,
      kind,
      warmTint,
    });
  }

  private createSharedLightingAndLamps(scene: Phaser.Scene): void {
    [160, 320, 480, 640].forEach((tx, index) => {
      this.addLight(
        scene,
        tx,
        32,
        1.15,
        0.52,
        index * 1.45,
        1.9 + index * 0.22,
        "top",
        0xffffff
      );
    });

    [140, 300, 460].forEach((ly, index) => {
      const lamp = scene.add
        .image(14, ly, WALL_LAMP_KEY)
        .setScale(2)
        .setRotation(Math.PI / 2)
        .setDepth(22);
      this.wallLamps.push(lamp);

      this.addLight(
        scene,
        30,
        ly,
        0.88,
        0.34,
        0.8 + index * 1.6,
        1.75 + index * 0.2,
        "side",
        0xe89a54
      );
    });

    [140, 460].forEach((ly, index) => {
      const lamp = scene.add
        .image(786, ly, WALL_LAMP_KEY)
        .setScale(2)
        .setRotation(-Math.PI / 2)
        .setDepth(22);
      this.wallLamps.push(lamp);

      this.addLight(
        scene,
        770,
        ly,
        0.88,
        0.34,
        2.3 + index * 1.9,
        1.85 + index * 0.25,
        "side",
        0xe89a54
      );
    });

    [160, 320, 480, 640].forEach((bx, index) => {
      const lamp = scene.add
        .image(bx, 586, WALL_LAMP_KEY)
        .setScale(2)
        .setRotation(Math.PI)
        .setDepth(22);
      this.wallLamps.push(lamp);

      this.addLight(
        scene,
        bx,
        566,
        0.84,
        0.3,
        1.1 + index * 1.35,
        1.65 + index * 0.18,
        "side",
        0xe0904c
      );
    });
  }

  private createRoomDecalLayers(scene: Phaser.Scene): void {
    const addDecal = (key: string, target: Phaser.GameObjects.Image[]) => {
      const img = scene.add
        .image(0, 0, key)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(0.6)
        .setVisible(false);
      target.push(img);
    };

    addDecal(ROOM1_DECALS_KEY, this.room1Objects);
    addDecal(ROOM2_DECALS_KEY, this.room2Objects);
    addDecal(ROOM3_DECALS_KEY, this.room3Objects);
    addDecal(BOSS_DECALS_KEY, this.bossObjects);
  }

  private applyRoomLighting(room: RoomKind): void {
    if (room === 3) {
      this.roomLightAlphaScale = 0.56;
      for (const light of this.lights) {
        light.sprite.setTint(light.kind === "top" ? 0x89afd4 : 0x6f94bd);
      }
      for (const lamp of this.wallLamps) {
        lamp.setTint(0x95b2d0).setAlpha(0.76);
      }
    } else if (room === 2) {
      this.roomLightAlphaScale = 0.86;
      for (const light of this.lights) {
        light.sprite.setTint(light.kind === "top" ? 0xe8c496 : 0xc99364);
      }
      for (const lamp of this.wallLamps) {
        lamp.clearTint().setAlpha(0.92);
      }
    } else {
      this.roomLightAlphaScale = 1;
      for (const light of this.lights) {
        light.sprite.setTint(light.warmTint);
      }
      for (const lamp of this.wallLamps) {
        lamp.clearTint().setAlpha(1);
      }
    }
  }

  public setRoom(room: RoomKind): void {
    const normalized: RoomKind = room ?? 1;
    if (this.activeRoom === normalized) return;
    this.activeRoom = normalized;

    const showRoom1 = normalized === 1;
    const showRoom2 = normalized === 2;
    const showRoom3 = normalized === 3;
    const showBoss = normalized === "boss";

    for (const obj of this.room1Objects) obj.setVisible(showRoom1);
    for (const obj of this.room2Objects) obj.setVisible(showRoom2);
    for (const obj of this.room3Objects) obj.setVisible(showRoom3);
    for (const obj of this.bossObjects) obj.setVisible(showBoss);

    this.applyRoomLighting(normalized);
  }

  public update(timeMs: number): void {
    const t = timeMs * 0.001;
    for (const light of this.lights) {
      const wave =
        0.65 * Math.sin(t * light.speed + light.phase) +
        0.35 * Math.sin(t * light.speed * 2.13 + light.phase * 1.7);
      const rawAlpha = Math.max(0.05, light.baseAlpha + wave * 0.055);
      light.sprite.setAlpha(rawAlpha * this.roomLightAlphaScale);
      light.sprite.setScale(light.baseScale * (1 + wave * 0.04));
    }
  }
}
