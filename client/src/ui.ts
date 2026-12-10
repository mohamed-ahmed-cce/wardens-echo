export type UiAdaptationId =
  | "reinforced-guard"
  | "merciless-echoes"
  | "enduring-menders"
  | "watchful-silence";

export type UiPlayerState = {
  slot?: number;
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  hp: number;
  maxHp: number;
  attackCooldown?: number;
  dashCooldown?: number;
  dashTimer?: number;
  dashDx?: number;
  dashDy?: number;
  respawnTimer?: number;
};

export type UiEnemyState = {
  id: string;
  type: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attackWindup: number;
  pendingAttack?: "slam" | "projectile" | null;
};

export type UiDoorState = {
  x: number;
  y: number;
  width: number;
  height: number;
  open: boolean;
};

export type UiPartyMemoryState = {
  meleeHits: number;
  deaths: number;
  damageTaken: number;
  supportKills: number;
};

export type UiDmPartySummary = {
  playerCount: number;
  livingPlayers: number;
  averageHpPercent: number;
  meleeHits: number;
  deaths: number;
  damageTaken: number;
  supportKills: number;
};

export type UiDmState = {
  room: number | "boss";
  observedSummary: UiDmPartySummary;
  eventId: string;
  eventDescription: string;
  narration: string;
  source: "ai" | "fallback";
  fallbackReason: string | null;
};

export type UiGameState = {
  currentRoom?: number | "boss";
  players: Record<string, UiPlayerState>;
  enemies: Record<string, UiEnemyState>;
  door?: UiDoorState;
  runComplete?: boolean;
  victory?: boolean;
  activeAdaptation?: UiAdaptationId | null;
  selectedAdaptation?: UiAdaptationId | null;
  wardenNarration?: string;
  partyMemory?: UiPartyMemoryState;
  dm?: UiDmState;
};

const DASH_COOLDOWN_MAX_SEC = 1.2;
const MELEE_COOLDOWN_MAX_SEC = 0.4;
const LOW_HP_THRESHOLD = 0.3;
const MAX_DM_LOG_ENTRIES = 24;
const SUBTITLE_DURATION_MS = 5000;

const ADAPTATION_INFO: Record<
  UiAdaptationId,
  { label: string; summary: string }
> = {
  "reinforced-guard": {
    label: "Reinforced Guard",
    summary: "Chasers gain extra health and brace against knockback.",
  },
  "merciless-echoes": {
    label: "Merciless Echoes",
    summary: "Dungeon foes and the Warden strike harder.",
  },
  "enduring-menders": {
    label: "Enduring Menders",
    summary: "Support caretakers have extra health and stronger heals.",
  },
  "watchful-silence": {
    label: "Watchful Silence",
    summary: "The Warden watches with baseline room encounters.",
  },
};

const EVENT_LABELS: Record<string, string> = {
  "standard-descent": "Standard Descent",
  "reinforce-guardians": "Reinforce Guardians",
  "sharpen-echoes": "Sharpen Echoes",
  "silence-menders": "Silence Menders",
};

type LogEntry = {
  key: string;
  room: number | "boss";
  roomLabel: string;
  eventLabel: string;
  narration: string;
};

function formatArchiveRoomHeading(room: number | "boss"): string {
  if (room === "boss") return "IV · The Sanctum (Boss)";
  if (room === 1) return "I · Room 1 of 4";
  if (room === 2) return "II · Room 2 of 4";
  if (room === 3) return "III · Room 3 of 4";
  return `Room ${room} of 4`;
}

function getPlayerIdentity(slot: number | undefined): {
  name: string;
  className: string;
  theme: "vanguard" | "strider";
} {
  if ((slot ?? 0) % 2 === 1) {
    return {
      name: "Player 2",
      className: "Astral Strider",
      theme: "strider",
    };
  }
  return {
    name: "Player 1",
    className: "Solar Vanguard",
    theme: "vanguard",
  };
}

function formatRoomProgress(room: number | "boss" | undefined): string {
  if (room === "boss") return "Room 4 of 4 · Boss";
  const num = typeof room === "number" ? room : 1;
  return `Room ${num} of 4`;
}

function formatFriendlyEvent(eventId: string): string {
  if (EVENT_LABELS[eventId]) return EVENT_LABELS[eventId];
  return eventId
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

function formatCooldown(remainingSec: number): string {
  if (remainingSec <= 0) return "Ready";
  return `${remainingSec.toFixed(1)}s`;
}

function getHpTone(ratio: number): "healthy" | "warn" | "low" {
  if (ratio <= LOW_HP_THRESHOLD) return "low";
  if (ratio <= 0.55) return "warn";
  return "healthy";
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  textContent?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}

function createCooldownSvg(kind: "dash" | "melee"): SVGSVGElement {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("hud-cd-svg");

  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("fill", "currentColor");
  if (kind === "dash") {
    // Stylized wind-step bolt icon
    path.setAttribute(
      "d",
      "M9.5 1.5L3 9h4.2L6.5 14.5L13 7H8.8L9.5 1.5z"
    );
  } else {
    // Stylized blade/slash icon
    path.setAttribute(
      "d",
      "M13.8 2.2l-3.6.7-5.5 5.5-1.5-.9-.9.9 1.6 1.6-1.9 1.9 1 1 1.9-1.9 1.6 1.6.9-.9-.9-1.5 5.5-5.5.8-3.5z"
    );
  }
  svg.append(path);
  return svg;
}

type HudRefs = {
  root: HTMLElement;
  topCenter: HTMLElement;
  roomLabel: HTMLElement;
  chamberMeta: HTMLElement;
  topAdaptChip: HTMLElement;
  wardenBox: HTMLElement;
  wardenName: HTMLElement;
  wardenHpText: HTMLElement;
  wardenHpFill: HTMLElement;
  localCard: HTMLElement;
  localName: HTMLElement;
  localClass: HTMLElement;
  localLowBadge: HTMLElement;
  localHpText: HTMLElement;
  localHpFill: HTMLElement;
  dashTile: HTMLElement;
  dashFill: HTMLElement;
  dashValue: HTMLElement;
  meleeTile: HTMLElement;
  meleeFill: HTMLElement;
  meleeValue: HTMLElement;
  allyCard: HTMLElement;
  allyName: HTMLElement;
  allyClass: HTMLElement;
  allyStateBadge: HTMLElement;
  allyHpText: HTMLElement;
  allyHpFill: HTMLElement;
};

const VICTORY_REVEAL_DELAY_MS = 1000;
const NEXT_ROOM_LINE_PATTERN =
  /\b(next\s+(room|chamber|hall)|hall\s+ahead|room\s+ahead|chamber\s+ahead|echo\s+ahead|corridor\s+ahead)\b/i;

const ROOM_ENTRY_LINES: Record<string, string> = {
  "1": "Here their names are still kept. Do not disturb them.",
  "2": "The water is getting in. I know. Walk on.",
  "3": "These I could not keep.",
  boss: "No water enters here. I will not allow it.",
};

function isBossRoomForwardLine(
  room: number | "boss" | undefined,
  line: string
): boolean {
  return room === "boss" && NEXT_ROOM_LINE_PATTERN.test(line);
}

let hudRefs: HudRefs | null = null;
let lastVictoryKey = "";
let victoryShown = false;
let victoryRevealTimer: number | null = null;
let lastRenderedState: UiGameState | null = null;
let lastSubtitleRoom: number | "boss" | null = null;
let lastSubtitleRunComplete = false;
let lastShownServerSubKey = "";
let entrySubtitleActive = false;
let queuedServerSubtitle: { key: string; line: string } | null = null;
let subtitleHideTimer: number | null = null;
let queuedSubtitleTimer: number | null = null;
let chronicleOpen = false;
let debugOpen = false;
let hasUnreadChronicle = false;
let lastChronicleKey = "";
let lastDebugKey = "";
let lastHintUnread: boolean | null = null;
let lastHintOpen: boolean | null = null;
let controlsInitialized = false;
const dmEventLog: LogEntry[] = [];

function toggleChronicle(forceState?: boolean): void {
  const next = typeof forceState === "boolean" ? forceState : !chronicleOpen;
  if (next === chronicleOpen) return;
  chronicleOpen = next;
  if (chronicleOpen) {
    hasUnreadChronicle = false;
  }
  updateChronicleHint();
  if (lastRenderedState) {
    updateChronicleOverlay(lastRenderedState, true);
  } else {
    const overlay = document.getElementById("chronicle-overlay");
    if (overlay) overlay.hidden = !chronicleOpen;
  }
}

function toggleDebug(forceState?: boolean): void {
  const next = typeof forceState === "boolean" ? forceState : !debugOpen;
  if (next === debugOpen) return;
  debugOpen = next;
  if (lastRenderedState) {
    updateDebugOverlay(lastRenderedState, true);
  } else {
    const overlay = document.getElementById("debug-overlay");
    if (overlay) overlay.hidden = !debugOpen;
  }
}

function ensureUiControls(): void {
  if (controlsInitialized || typeof window === "undefined") return;
  controlsInitialized = true;

  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          toggleChronicle();
        }
        return;
      }

      if (
        (e.code === "Backquote" || e.key === "`") &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        if (!e.repeat) {
          e.preventDefault();
          toggleDebug();
        }
        return;
      }

      if (e.key === "Escape" && !e.repeat) {
        if (chronicleOpen) {
          e.preventDefault();
          toggleChronicle(false);
        } else if (debugOpen) {
          e.preventDefault();
          toggleDebug(false);
        }
      }
    },
    { capture: true }
  );
}

function ensureHudRefs(container: HTMLElement): HudRefs {
  if (hudRefs && hudRefs.root === container) return hudRefs;

  container.replaceChildren();

  // Top-Center: Slim room counter + friendly active adaptation chip + Boss Warden bar
  const topCenter = el("section", "hud-pill hud-top-center");
  const topRow = el("div", "hud-room-row");
  const roomLabel = el("span", "hud-room-label", "Room 1 of 4");
  const chamberMeta = el("span", "hud-chamber-meta", "Connecting...");
  const topAdaptChip = el("span", "hud-adapt-chip");
  topAdaptChip.hidden = true;
  topRow.append(roomLabel, chamberMeta, topAdaptChip);

  const wardenBox = el("div", "hud-warden-box");
  wardenBox.hidden = true;
  const wardenHead = el("div", "hud-warden-head");
  const wardenName = el("span", "hud-warden-name", "The Warden");
  const wardenHpText = el("span", "hud-warden-hp", "180 / 180");
  wardenHead.append(wardenName, wardenHpText);
  const wardenTrack = el("div", "hud-warden-track");
  const wardenHpFill = el("div", "hud-warden-fill");
  wardenTrack.append(wardenHpFill);
  wardenBox.append(wardenHead, wardenTrack);

  topCenter.append(topRow, wardenBox);

  // Bottom-Left: Local player HP + Cooldown icons
  const localCard = el("section", "hud-card hud-bottom-left");
  const localTop = el("div", "hud-card-head");
  const localIdentity = el("div", "hud-identity");
  const localName = el("span", "hud-player-name", "Player 1");
  const localClass = el("span", "hud-player-class", "Solar Vanguard");
  localIdentity.append(localName, localClass);

  const localBadges = el("div", "hud-badges");
  const localLowBadge = el("span", "hud-badge hud-badge-low", "⚠ LOW HP");
  localLowBadge.hidden = true;
  const localHpText = el("span", "hud-hp-num", "100 / 100");
  localBadges.append(localLowBadge, localHpText);
  localTop.append(localIdentity, localBadges);

  const localHpTrack = el("div", "hud-bar-track");
  const localHpFill = el("div", "hud-bar-fill");
  localHpTrack.append(localHpFill);

  const cooldownRow = el("div", "hud-cooldowns");

  const dashTile = el("div", "hud-cd-tile");
  const dashIcon = el("span", "hud-cd-icon hud-cd-icon-dash");
  dashIcon.append(createCooldownSvg("dash"));
  const dashInfo = el("div", "hud-cd-meta");
  const dashHead = el("div", "hud-cd-head");
  dashHead.append(
    el("span", "hud-cd-key", "Shift"),
    el("span", "hud-cd-val", "Ready")
  );
  const dashValue = dashHead.lastElementChild as HTMLElement;
  const dashTrack = el("div", "hud-cd-track");
  const dashFill = el("div", "hud-cd-fill hud-cd-dash");
  dashTrack.append(dashFill);
  dashInfo.append(dashHead, dashTrack);
  dashTile.append(dashIcon, dashInfo);

  const meleeTile = el("div", "hud-cd-tile");
  const meleeIcon = el("span", "hud-cd-icon hud-cd-icon-melee");
  meleeIcon.append(createCooldownSvg("melee"));
  const meleeInfo = el("div", "hud-cd-meta");
  const meleeHead = el("div", "hud-cd-head");
  meleeHead.append(
    el("span", "hud-cd-key", "Click"),
    el("span", "hud-cd-val", "Ready")
  );
  const meleeValue = meleeHead.lastElementChild as HTMLElement;
  const meleeTrack = el("div", "hud-cd-track");
  const meleeFill = el("div", "hud-cd-fill hud-cd-melee");
  meleeTrack.append(meleeFill);
  meleeInfo.append(meleeHead, meleeTrack);
  meleeTile.append(meleeIcon, meleeInfo);

  cooldownRow.append(dashTile, meleeTile);
  localCard.append(localTop, localHpTrack, cooldownRow);

  // Bottom-Right: Slim Ally Card (hidden in solo)
  const allyCard = el("section", "hud-card hud-bottom-right");
  allyCard.hidden = true;
  const allyTop = el("div", "hud-card-head");
  const allyIdentity = el("div", "hud-identity");
  const allyName = el("span", "hud-player-name", "Player 2");
  const allyClass = el("span", "hud-player-class", "Astral Strider");
  allyIdentity.append(allyName, allyClass);

  const allyRight = el("div", "hud-badges");
  const allyStateBadge = el("span", "hud-badge hud-badge-alive", "Alive");
  const allyHpText = el("span", "hud-hp-num", "100 / 100");
  allyRight.append(allyStateBadge, allyHpText);
  allyTop.append(allyIdentity, allyRight);

  const allyHpTrack = el("div", "hud-bar-track");
  const allyHpFill = el("div", "hud-bar-fill");
  allyHpTrack.append(allyHpFill);

  allyCard.append(allyTop, allyHpTrack);

  container.append(topCenter, localCard, allyCard);

  hudRefs = {
    root: container,
    topCenter,
    roomLabel,
    chamberMeta,
    topAdaptChip,
    wardenBox,
    wardenName,
    wardenHpText,
    wardenHpFill,
    localCard,
    localName,
    localClass,
    localLowBadge,
    localHpText,
    localHpFill,
    dashTile,
    dashFill,
    dashValue,
    meleeTile,
    meleeFill,
    meleeValue,
    allyCard,
    allyName,
    allyClass,
    allyStateBadge,
    allyHpText,
    allyHpFill,
  };
  return hudRefs;
}

function updateHud(
  state: UiGameState,
  localSocketId: string | undefined
): void {
  const hudEl = document.getElementById("hud-overlay");
  if (!hudEl) return;

  const refs = ensureHudRefs(hudEl);
  const localId = localSocketId ?? "";
  const localPlayer = state.players[localId] ?? null;

  // Local player bottom-left
  if (localPlayer) {
    const idInfo = getPlayerIdentity(localPlayer.slot);
    refs.localCard.dataset.theme = idInfo.theme;
    refs.localName.textContent = `${idInfo.name} · You`;
    refs.localClass.textContent = idInfo.className;

    const maxHp = Math.max(1, localPlayer.maxHp || 100);
    const hp = Math.max(0, Math.min(maxHp, Math.ceil(localPlayer.hp)));
    const ratio = hp / maxHp;
    const isDead = hp <= 0;
    const isLow = !isDead && ratio <= LOW_HP_THRESHOLD;
    const tone = getHpTone(ratio);

    refs.localCard.classList.toggle("is-low-hp", isLow);
    refs.localCard.classList.toggle("is-downed", isDead);
    refs.localHpFill.dataset.tone = isDead ? "downed" : tone;
    refs.localHpFill.style.width = `${Math.round(ratio * 100)}%`;
    if (isDead) {
      const respawn = Math.max(0, localPlayer.respawnTimer ?? 0);
      refs.localHpText.textContent = `0 / ${maxHp}`;
      refs.localLowBadge.hidden = false;
      refs.localLowBadge.className = "hud-badge hud-badge-downed";
      refs.localLowBadge.textContent = `Downed ${respawn.toFixed(1)}s`;
    } else if (isLow) {
      refs.localHpText.textContent = `${hp} / ${maxHp}`;
      refs.localLowBadge.hidden = false;
      refs.localLowBadge.className = "hud-badge hud-badge-low";
      refs.localLowBadge.textContent = "⚠ LOW HP";
    } else {
      refs.localHpText.textContent = `${hp} / ${maxHp}`;
      refs.localLowBadge.hidden = true;
    }

    const dashCd = Math.max(0, localPlayer.dashCooldown ?? 0);
    const dashReadyRatio = Math.max(
      0,
      Math.min(1, 1 - dashCd / DASH_COOLDOWN_MAX_SEC)
    );
    const dashReady = dashCd <= 0 && !isDead;
    refs.dashFill.style.width = `${Math.round(dashReadyRatio * 100)}%`;
    refs.dashTile.classList.toggle("is-ready", dashReady);
    refs.dashValue.textContent = isDead ? "—" : formatCooldown(dashCd);

    const meleeCd = Math.max(0, localPlayer.attackCooldown ?? 0);
    const meleeReadyRatio = Math.max(
      0,
      Math.min(1, 1 - meleeCd / MELEE_COOLDOWN_MAX_SEC)
    );
    const meleeReady = meleeCd <= 0 && !isDead;
    refs.meleeFill.style.width = `${Math.round(meleeReadyRatio * 100)}%`;
    refs.meleeTile.classList.toggle("is-ready", meleeReady);
    refs.meleeValue.textContent = isDead ? "—" : formatCooldown(meleeCd);
  } else {
    refs.localCard.dataset.theme = "vanguard";
    refs.localCard.classList.remove("is-low-hp", "is-downed");
    refs.localLowBadge.hidden = true;
    refs.localName.textContent = "Connecting";
    refs.localClass.textContent = "Sanctum";
    refs.localHpText.textContent = "— / —";
    refs.localHpFill.style.width = "0%";
    refs.dashFill.style.width = "0%";
    refs.dashTile.classList.remove("is-ready");
    refs.dashValue.textContent = "—";
    refs.meleeFill.style.width = "0%";
    refs.meleeTile.classList.remove("is-ready");
    refs.meleeValue.textContent = "—";
  }

  // Top-Center Room Counter (+ friendly Adaptation Chip on Run 2+ & Warden bar in Boss Room)
  refs.roomLabel.textContent = formatRoomProgress(state.currentRoom);
  if (state.activeAdaptation && ADAPTATION_INFO[state.activeAdaptation]) {
    const info = ADAPTATION_INFO[state.activeAdaptation];
    refs.topAdaptChip.hidden = false;
    refs.topAdaptChip.textContent = info.label;
    refs.topAdaptChip.title = info.summary;
  } else {
    refs.topAdaptChip.hidden = true;
  }
  const enemiesList = Object.values(state.enemies);
  const isBossRoom = state.currentRoom === "boss";
  const warden = enemiesList.find((enemy) => enemy.type === "warden") ?? null;
  const wardenAlive = Boolean(
    isBossRoom && warden && warden.hp > 0 && !state.runComplete && !state.victory
  );

  refs.topCenter.classList.toggle("is-boss-room", wardenAlive);

  if (isBossRoom) {
    refs.chamberMeta.textContent = wardenAlive ? "Boss" : "Cleared";
    refs.chamberMeta.classList.remove("is-door-open");
    refs.wardenBox.hidden = !wardenAlive;

    if (wardenAlive && warden) {
      refs.wardenName.textContent = "The Warden";
      const wMax = Math.max(1, warden.maxHp || 180);
      const wHp = Math.max(0, Math.min(wMax, Math.ceil(warden.hp)));
      const wRatio = wHp / wMax;
      refs.wardenHpFill.style.width = `${Math.round(wRatio * 100)}%`;
      refs.wardenHpText.textContent = `${wHp} / ${wMax}`;
      refs.wardenBox.classList.toggle("is-low-hp", wRatio <= 0.25);
    } else {
      refs.wardenBox.classList.remove("is-low-hp");
    }
  } else {
    refs.wardenBox.hidden = true;
    refs.wardenBox.classList.remove("is-low-hp");
    if (state.door?.open) {
      refs.chamberMeta.textContent = "Door Open";
      refs.chamberMeta.classList.add("is-door-open");
    } else {
      const count = enemiesList.length;
      refs.chamberMeta.textContent = `${count} ${count === 1 ? "foe" : "foes"}`;
      refs.chamberMeta.classList.remove("is-door-open");
    }
  }

  // Bottom-Right Ally (hidden cleanly in solo)
  const allyEntry = Object.entries(state.players).find(
    ([id]) => id !== localId
  );

  if (allyEntry) {
    refs.allyCard.hidden = false;
    const [, ally] = allyEntry;
    const allyInfo = getPlayerIdentity(ally.slot);
    refs.allyCard.dataset.theme = allyInfo.theme;
    refs.allyName.textContent = `${allyInfo.name} · Ally`;
    refs.allyClass.textContent = allyInfo.className;

    const aMax = Math.max(1, ally.maxHp || 100);
    const aHp = Math.max(0, Math.min(aMax, Math.ceil(ally.hp)));
    const aRatio = aHp / aMax;
    const allyDead = aHp <= 0;
    const allyLow = !allyDead && aRatio <= LOW_HP_THRESHOLD;
    const allyTone = getHpTone(aRatio);

    refs.allyCard.classList.toggle("is-low-hp", allyLow);
    refs.allyCard.classList.toggle("is-downed", allyDead);
    refs.allyHpFill.dataset.tone = allyDead ? "downed" : allyTone;
    refs.allyHpFill.style.width = `${Math.round(aRatio * 100)}%`;

    if (allyDead) {
      const respawn = Math.max(0, ally.respawnTimer ?? 0);
      refs.allyStateBadge.className = "hud-badge hud-badge-downed";
      refs.allyStateBadge.textContent = `Downed ${respawn.toFixed(1)}s`;
      refs.allyHpText.textContent = `0 / ${aMax}`;
    } else if (allyLow) {
      refs.allyStateBadge.className = "hud-badge hud-badge-low";
      refs.allyStateBadge.textContent = "⚠ LOW";
      refs.allyHpText.textContent = `${aHp} / ${aMax}`;
    } else {
      refs.allyStateBadge.className = "hud-badge hud-badge-alive";
      refs.allyStateBadge.textContent = "Alive";
      refs.allyHpText.textContent = `${aHp} / ${aMax}`;
    }
  } else {
    refs.allyCard.hidden = true;
  }
}

function getLatestWardenLine(state: UiGameState): string {
  if (state.runComplete && state.wardenNarration) {
    if (isBossRoomForwardLine(state.currentRoom, state.wardenNarration)) {
      return "";
    }
    return state.wardenNarration;
  }
  if (state.dm?.narration) {
    if (isBossRoomForwardLine(state.currentRoom, state.dm.narration)) {
      return "";
    }
    return state.dm.narration;
  }
  return "";
}

function showSubtitleLine(
  subEl: HTMLElement,
  line: string,
  onFadeOut?: () => void
): void {
  const portrait = el("div", "subtitle-portrait");
  portrait.setAttribute("aria-hidden", "true");
  portrait.append(el("span", "subtitle-portrait-glyph", "W"));

  const body = el("div", "subtitle-body");
  const speaker = el("span", "subtitle-speaker", "The Warden");
  const text = el("p", "subtitle-text", line);
  body.append(speaker, text);

  subEl.replaceChildren(portrait, body);

  subEl.classList.remove("is-visible");
  void subEl.offsetWidth;
  subEl.classList.add("is-visible");

  if (subtitleHideTimer !== null) {
    window.clearTimeout(subtitleHideTimer);
  }
  if (queuedSubtitleTimer !== null) {
    window.clearTimeout(queuedSubtitleTimer);
    queuedSubtitleTimer = null;
  }

  subtitleHideTimer = window.setTimeout(() => {
    subEl.classList.remove("is-visible");
    subtitleHideTimer = null;
    if (onFadeOut) {
      onFadeOut();
    }
  }, SUBTITLE_DURATION_MS);
}

function updateWardenSubtitle(state: UiGameState): void {
  const subEl = document.getElementById("warden-subtitle");
  if (!subEl) return;

  const room: number | "boss" = state.currentRoom ?? 1;
  const runEnded = Boolean(state.runComplete || state.victory);
  const enteredNewRoom =
    lastSubtitleRoom === null ||
    room !== lastSubtitleRoom ||
    (lastSubtitleRunComplete && !runEnded);

  if (runEnded && !lastSubtitleRunComplete) {
    lastSubtitleRunComplete = true;
    entrySubtitleActive = false;
    queuedServerSubtitle = null;
    const endLine = getLatestWardenLine(state).trim();
    const endKey = `${room}|end|${endLine}`;
    if (endLine && endKey !== lastShownServerSubKey) {
      lastShownServerSubKey = endKey;
      showSubtitleLine(subEl, endLine);
    }
    return;
  }

  lastSubtitleRunComplete = runEnded;

  if (enteredNewRoom && !runEnded) {
    lastSubtitleRoom = room;
    queuedServerSubtitle = null;
    entrySubtitleActive = true;

    const serverLine = getLatestWardenLine(state).trim();
    const serverKey = `${room}|0|${serverLine}`;
    if (serverLine && serverKey !== lastShownServerSubKey) {
      queuedServerSubtitle = { key: serverKey, line: serverLine };
    }

    const entryLine = ROOM_ENTRY_LINES[String(room)];
    if (entryLine) {
      showSubtitleLine(subEl, entryLine, () => {
        entrySubtitleActive = false;
        const pending = queuedServerSubtitle;
        if (pending && lastSubtitleRoom === room && !lastSubtitleRunComplete) {
          queuedServerSubtitle = null;
          lastShownServerSubKey = pending.key;
          queuedSubtitleTimer = window.setTimeout(() => {
            queuedSubtitleTimer = null;
            const targetSub = document.getElementById("warden-subtitle");
            if (targetSub && lastSubtitleRoom === room && !lastSubtitleRunComplete) {
              showSubtitleLine(targetSub, pending.line);
            }
          }, 300);
        }
      });
      return;
    }
    entrySubtitleActive = false;
  }

  const line = getLatestWardenLine(state).trim();
  if (!line) {
    if (room === "boss" && !entrySubtitleActive) {
      if (subtitleHideTimer !== null) {
        window.clearTimeout(subtitleHideTimer);
        subtitleHideTimer = null;
      }
      subEl.classList.remove("is-visible");
    }
    return;
  }

  const subKey = `${room}|${runEnded ? 1 : 0}|${line}`;
  if (subKey === lastShownServerSubKey) return;

  if (entrySubtitleActive) {
    queuedServerSubtitle = { key: subKey, line };
    return;
  }

  lastShownServerSubKey = subKey;
  showSubtitleLine(subEl, line);
}

function recordDmEvent(dm: UiDmState | undefined): boolean {
  if (!dm) return false;
  if (isBossRoomForwardLine(dm.room, dm.narration)) {
    return false;
  }
  const key = `${dm.room}|${dm.eventId}|${dm.narration}`;
  if (dmEventLog.length > 0 && dmEventLog[0].key === key) {
    return false;
  }

  dmEventLog.unshift({
    key,
    room: dm.room,
    roomLabel: formatRoomProgress(dm.room),
    eventLabel: formatFriendlyEvent(dm.eventId),
    narration: dm.narration,
  });

  if (dmEventLog.length > MAX_DM_LOG_ENTRIES) {
    dmEventLog.length = MAX_DM_LOG_ENTRIES;
  }
  return true;
}

function updateVictoryOverlay(state: UiGameState): void {
  const overlay = document.getElementById("victory-overlay");
  if (!overlay) return;

  const isVictory = Boolean(state.runComplete || state.victory);
  if (!isVictory) {
    if (victoryRevealTimer !== null) {
      window.clearTimeout(victoryRevealTimer);
      victoryRevealTimer = null;
    }
    victoryShown = false;
    overlay.classList.remove("is-visible");
    if (!overlay.hidden) {
      overlay.hidden = true;
    }
    lastVictoryKey = "";
    return;
  }

  const selectedId = state.selectedAdaptation ?? "watchful-silence";
  const adaptInfo = ADAPTATION_INFO[selectedId];
  const memory: UiPartyMemoryState = state.partyMemory ?? {
    meleeHits: 0,
    deaths: 0,
    damageTaken: 0,
    supportKills: 0,
  };

  const vKey = [
    selectedId,
    memory.meleeHits,
    memory.deaths,
    memory.damageTaken,
    memory.supportKills,
  ].join("|");

  if (vKey !== lastVictoryKey) {
    lastVictoryKey = vKey;
    overlay.replaceChildren();

    const card = el("section", "victory-card");
    const wardenLine = el(
      "p",
      "victory-warden-line",
      "“Even shattered, the sanctum keeps the measure of your steps.”"
    );
    wardenLine.setAttribute("dir", "auto");
    card.append(
      el("div", "victory-eyebrow", "Sanctum Cleared"),
      el("h2", "victory-title", "The Warden Has Fallen"),
      wardenLine
    );

    const adaptBox = el("div", "victory-adapt-box");
    adaptBox.append(
      el("span", "victory-adapt-label", "Next Run Adaptation"),
      el("span", "victory-adapt-name", adaptInfo.label),
      el("p", "victory-adapt-summary", adaptInfo.summary)
    );
    card.append(adaptBox);

    const stats = el("div", "victory-stats-grid");
    const cells: Array<[string, number]> = [
      ["Melee Hits", memory.meleeHits],
      ["Deaths", memory.deaths],
      ["Damage Taken", memory.damageTaken],
      ["Supports Slain", memory.supportKills],
    ];
    for (const [label, value] of cells) {
      const cell = el("div", "victory-stat-cell");
      cell.append(
        el("div", "victory-stat-label", label),
        el("div", "victory-stat-value", String(value))
      );
      stats.append(cell);
    }
    card.append(stats);

    const prompt = el("div", "victory-prompt");
    prompt.append(
      document.createTextNode("Press "),
      el("kbd", "victory-kbd", "R"),
      document.createTextNode(" to begin the next run")
    );
    card.append(prompt);

    overlay.append(card);
  }

  if (victoryShown) {
    overlay.hidden = false;
    overlay.classList.add("is-visible");
    return;
  }

  overlay.hidden = true;
  overlay.classList.remove("is-visible");
  if (victoryRevealTimer === null) {
    victoryRevealTimer = window.setTimeout(() => {
      victoryRevealTimer = null;
      victoryShown = true;
      const targetOverlay = document.getElementById("victory-overlay");
      if (!targetOverlay) return;
      targetOverlay.hidden = false;
      targetOverlay.classList.remove("is-visible");
      void targetOverlay.offsetWidth;
      targetOverlay.classList.add("is-visible");
    }, VICTORY_REVEAL_DELAY_MS);
  }
}

function updateChronicleHint(): void {
  const hint = document.getElementById("chronicle-hint");
  if (!hint) return;

  if (
    lastHintUnread === hasUnreadChronicle &&
    lastHintOpen === chronicleOpen &&
    hint.childElementCount > 0
  ) {
    return;
  }
  lastHintUnread = hasUnreadChronicle;
  lastHintOpen = chronicleOpen;

  hint.classList.toggle("is-open", chronicleOpen);
  hint.setAttribute("role", "button");
  hint.setAttribute("tabindex", "-1");
  hint.setAttribute("aria-expanded", String(chronicleOpen));

  hint.replaceChildren();
  const kbd = el("kbd", "chronicle-hint-kbd", "Tab");
  const label = el("span", "chronicle-hint-label", "Chronicle");
  hint.append(kbd, label);

  if (hasUnreadChronicle && !chronicleOpen) {
    const dot = el("span", "chronicle-unread-dot");
    dot.setAttribute("aria-label", "Unread Chronicle entries");
    hint.append(dot);
  }

  if (!hint.dataset.boundClick) {
    hint.dataset.boundClick = "1";
    hint.addEventListener("click", (e) => {
      e.preventDefault();
      (hint as HTMLElement).blur();
      toggleChronicle();
    });
  }
}

function updateChronicleOverlay(state: UiGameState, forceRender = false): void {
  const overlay = document.getElementById("chronicle-overlay");
  if (!overlay) return;

  overlay.hidden = !chronicleOpen;
  if (!chronicleOpen) return;

  const activeId = state.activeAdaptation ?? null;
  const selectedId = state.selectedAdaptation ?? null;

  const renderKey = [
    activeId ?? "none",
    selectedId ?? "none",
    state.currentRoom ?? 1,
    dmEventLog.map((entry) => entry.key).join("~"),
  ].join("|");

  if (!forceRender && renderKey === lastChronicleKey) return;
  lastChronicleKey = renderKey;

  overlay.replaceChildren();

  const folio = el("article", "chronicle-folio");
  folio.setAttribute("role", "dialog");
  folio.setAttribute("aria-modal", "false");
  folio.setAttribute("aria-label", "The Chronicle");

  // Header
  const header = el("header", "chronicle-header");
  const titleGroup = el("div", "chronicle-title-group");
  titleGroup.append(
    el("div", "chronicle-eyebrow", "Sanctum Record · Archival Folio"),
    el("h2", "chronicle-title", "The Chronicle")
  );

  const closeWrap = el("div", "chronicle-close-wrap");
  closeWrap.append(el("span", "chronicle-key-tip", "Tab / Esc"));
  const closeBtn = el("button", "chronicle-close-btn", "Close");
  closeBtn.type = "button";
  closeBtn.tabIndex = -1;
  closeBtn.addEventListener("click", () => {
    closeBtn.blur();
    toggleChronicle(false);
  });
  closeWrap.append(closeBtn);
  header.append(titleGroup, closeWrap);
  folio.append(header);

  // Adaptation ledger (Current & Next only, friendly copy only)
  const ledger = el("section", "chronicle-adapt-ledger");

  const currentCard = el("div", "chronicle-adapt-card is-current");
  const activeInfo = activeId ? ADAPTATION_INFO[activeId] : null;
  currentCard.append(
    el("div", "chronicle-adapt-kicker", "Current Descent"),
    el(
      "div",
      "chronicle-adapt-name",
      activeInfo ? activeInfo.label : "Baseline Watch"
    ),
    el(
      "p",
      "chronicle-adapt-summary",
      activeInfo ? activeInfo.summary : "No prior imprint shapes this run."
    )
  );

  const nextCard = el("div", "chronicle-adapt-card is-next");
  const nextInfo = selectedId ? ADAPTATION_INFO[selectedId] : null;
  nextCard.append(
    el("div", "chronicle-adapt-kicker", "Next Descent"),
    el(
      "div",
      "chronicle-adapt-name",
      nextInfo ? nextInfo.label : "Unshaped Echo"
    ),
    el(
      "p",
      "chronicle-adapt-summary",
      nextInfo
        ? nextInfo.summary
        : "The Warden watches how the party fights."
    )
  );

  ledger.append(currentCard, nextCard);
  folio.append(ledger);

  // Entries grouped by room
  const recordsSection = el("section", "chronicle-records");
  recordsSection.append(
    el("h3", "chronicle-records-title", "Inscriptions by Chamber")
  );

  if (dmEventLog.length === 0) {
    recordsSection.append(
      el(
        "p",
        "chronicle-empty",
        "No omens recorded yet. Advance into the stone halls."
      )
    );
  } else {
    const grouped = new Map<
      string,
      { heading: string; isCurrentRoom: boolean; entries: LogEntry[] }
    >();

    for (const entry of dmEventLog) {
      const groupKey = String(entry.room);
      let group = grouped.get(groupKey);
      if (!group) {
        group = {
          heading: formatArchiveRoomHeading(entry.room),
          isCurrentRoom: entry.room === (state.currentRoom ?? 1),
          entries: [],
        };
        grouped.set(groupKey, group);
      }
      group.entries.push(entry);
    }

    const chapterList = el("div", "chronicle-chapters");
    for (const group of grouped.values()) {
      const chapter = el(
        "section",
        group.isCurrentRoom
          ? "chronicle-chapter is-current-room"
          : "chronicle-chapter"
      );
      const chapterHead = el("div", "chronicle-chapter-head");
      chapterHead.append(el("span", "chronicle-chapter-title", group.heading));
      if (group.isCurrentRoom) {
        chapterHead.append(el("span", "chronicle-chapter-badge", "Current"));
      }
      chapter.append(chapterHead);

      const entryList = el("div", "chronicle-entries");
      for (const item of group.entries) {
        const row = el("div", "chronicle-entry");
        row.append(el("div", "chronicle-entry-omen", item.eventLabel));
        const line = el("p", "chronicle-entry-line", item.narration);
        line.setAttribute("dir", "auto");
        row.append(line);
        entryList.append(row);
      }
      chapter.append(entryList);
      chapterList.append(chapter);
    }
    recordsSection.append(chapterList);
  }

  folio.append(recordsSection);
  overlay.append(folio);
}

function updateDebugOverlay(state: UiGameState, forceRender = false): void {
  const overlay = document.getElementById("debug-overlay");
  if (!overlay) return;

  overlay.hidden = !debugOpen;
  if (!debugOpen) return;

  const memory: UiPartyMemoryState = state.partyMemory ?? {
    meleeHits: 0,
    deaths: 0,
    damageTaken: 0,
    supportKills: 0,
  };
  const dm = state.dm;
  const aiOn = dm?.source === "ai";
  const roomProgress = formatRoomProgress(state.currentRoom);

  const renderKey = [
    dm?.source ?? "none",
    dm?.fallbackReason ?? "none",
    dm?.eventId ?? "none",
    dm?.eventDescription ?? "",
    state.activeAdaptation ?? "none",
    state.selectedAdaptation ?? "none",
    roomProgress,
    memory.meleeHits,
    memory.deaths,
    memory.damageTaken,
    memory.supportKills,
  ].join("|");

  if (!forceRender && renderKey === lastDebugKey) return;
  lastDebugKey = renderKey;

  overlay.replaceChildren();

  const header = el("div", "debug-header");
  header.append(el("span", "debug-title", "Warden Debug"));

  const statusRow = el("div", "debug-header-right");
  const aiChip = el(
    "span",
    aiOn ? "debug-ai-chip is-ai-on" : "debug-ai-chip is-scripted",
    aiOn ? "Warden AI" : "Scripted Warden"
  );
  const closeBtn = el("button", "debug-close-btn", "` / Esc");
  closeBtn.type = "button";
  closeBtn.tabIndex = -1;
  closeBtn.addEventListener("click", () => {
    closeBtn.blur();
    toggleDebug(false);
  });
  statusRow.append(aiChip, closeBtn);
  header.append(statusRow);
  overlay.append(header);

  const metaBox = el("div", "debug-meta-list");
  const rows: Array<[string, string]> = [
    [
      "Mode",
      dm?.fallbackReason
        ? `Fallback (${dm.fallbackReason})`
        : aiOn
          ? "Live AI"
          : "Fallback",
    ],
    ["Room", roomProgress],
    ["Active ID", state.activeAdaptation ?? "none"],
    ["Selected ID", state.selectedAdaptation ?? "none"],
    ["Event ID", dm?.eventId ?? "none"],
  ];
  for (const [keyText, valText] of rows) {
    const row = el("div", "debug-kv");
    row.append(el("span", "debug-k", keyText), el("code", "debug-v", valText));
    metaBox.append(row);
  }
  overlay.append(metaBox);

  if (dm?.eventDescription) {
    const desc = el("p", "debug-event-desc", dm.eventDescription);
    desc.setAttribute("dir", "auto");
    overlay.append(desc);
  }

  const grid = el("div", "debug-stats-grid");
  const metrics: Array<[string, number]> = [
    ["Melee Hits", memory.meleeHits],
    ["Deaths", memory.deaths],
    ["Damage", memory.damageTaken],
    ["Supports", memory.supportKills],
  ];
  for (const [label, value] of metrics) {
    const cell = el("div", "debug-stat-cell");
    cell.append(
      el("div", "debug-k", label),
      el("div", "debug-stat-val", String(value))
    );
    grid.append(cell);
  }
  overlay.append(grid);
}

ensureUiControls();

export function updateGameUi(
  state: UiGameState,
  localSocketId: string | undefined
): void {
  ensureUiControls();
  lastRenderedState = state;

  const addedEntry = recordDmEvent(state.dm);
  if (addedEntry && !chronicleOpen) {
    hasUnreadChronicle = true;
  }

  updateHud(state, localSocketId);
  updateWardenSubtitle(state);
  updateChronicleHint();
  updateChronicleOverlay(state);
  updateDebugOverlay(state);
  updateVictoryOverlay(state);
}
