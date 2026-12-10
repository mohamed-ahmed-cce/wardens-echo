import express from "express";
import http from "http";
import cors from "cors";
import { Server } from "socket.io";
import {
  createFallbackDmState,
  createInitialDmState,
  DmRequestContext,
  DmState,
  getLegalEventEffect,
  LEGAL_EVENTS_MAP,
  LegalEventId,
  PartySummary,
  requestDungeonMasterDecision,
} from "./dungeon-master";

const CLIENT_ORIGIN =
  process.env.CLIENT_ORIGIN?.trim().replace(/\/+$/, "") ||
  "http://localhost:5173";

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.get("/health", (_req, res) => {
  res.status(200).send("ok");
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: CLIENT_ORIGIN } });

type Player = {
  slot: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  hp: number;
  maxHp: number;
  attackCooldown: number;
  dashCooldown: number;
  dashTimer: number;
  dashDx: number;
  dashDy: number;
  respawnTimer: number;
};

type EnemyType = "chaser" | "shooter" | "support" | "warden";

type RoomId = 1 | 2 | 3 | "boss";

type WardenAttack = "slam" | "projectile";

type AdaptationId =
  | "reinforced-guard"
  | "merciless-echoes"
  | "enduring-menders"
  | "watchful-silence";

type PartyMemory = {
  meleeHits: number;
  deaths: number;
  damageTaken: number;
  supportKills: number;
};

type EnemySpawn = {
  id: string;
  type: EnemyType;
  x: number;
  y: number;
};

type DoorDefinition = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type RoomDefinition = {
  id: RoomId;
  enemies: EnemySpawn[];
  door: DoorDefinition;
  nextRoom: RoomId | null;
  playerSpawn: { x: number; y: number };
};

type Enemy = {
  id: string;
  type: EnemyType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  speed: number;
  attackWindup: number;
  attackCooldown: number;
  spawnX: number;
  spawnY: number;
  pendingAttack?: WardenAttack | null;
};

type Projectile = {
  id: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  speed: number;
  damage: number;
};

const players = new Map<string, Player>();
const enemies = new Map<string, Enemy>();
const projectiles = new Map<string, Projectile>();
const defeatedEnemies = new Set<string>();

let nextProjectileId = 0;

const SPEED = 180;
const TICK = 20;

const PLAYER_MAX_HP = 100;
const ENEMY_MAX_HP = 30;
const ATTACK_DAMAGE = 10;
const ATTACK_RANGE = 90;
const ATTACK_COOLDOWN = 0.4;
const ATTACK_BUFFER_SEC = 0.15;
const ATTACK_BUFFER_EXPIRE_SEC = 0.2;

type BufferedAttack = {
  angle: number;
  timer: number;
};

const attackBuffers = new Map<Player, BufferedAttack>();
const ENEMY_SPEED = 70;
const ENEMY_CONTACT_DAMAGE = 10;
const ENEMY_CONTACT_COOLDOWN = 1;
const DASH_SPEED = 520;
const DASH_DURATION = 0.15;
const DASH_COOLDOWN = 1.2;
const ENEMY_ATTACK_WINDUP = 0.6;
const ENEMY_ATTACK_COOLDOWN = 1.2;
const ENEMY_ATTACK_RANGE = 45;
const ENEMY_ATTACK_DAMAGE = 15;
const PROJECTILE_SPEED = 220;
const PROJECTILE_DAMAGE = 10;
const PROJECTILE_RADIUS = 8;
const SHOOTER_PREFERRED_DISTANCE = 220;
const SUPPORT_HEAL_AMOUNT = 5;
const SUPPORT_HEAL_COOLDOWN = 3;
const SUPPORT_HEAL_RANGE = 120;
const SUPPORT_HEAL_WINDUP = 0.5;
const WORLD_WIDTH = 800;
const WORLD_HEIGHT = 600;
const WALL_THICKNESS = 20;
const PLAYER_HALF_SIZE = 12;
const TRANSITION_COOLDOWN = 0.5;
const WARDEN_MAX_HP = 180;
const WARDEN_SPEED = 60;
const WARDEN_HALF_SIZE = 24;
const WARDEN_SLAM_RANGE = 85;
const WARDEN_SLAM_WINDUP = 0.8;
const WARDEN_SLAM_DAMAGE = 25;
const WARDEN_SLAM_COOLDOWN = 1.6;
const WARDEN_PROJECTILE_RANGE = 450;
const WARDEN_PROJECTILE_WINDUP = 0.7;
const WARDEN_PROJECTILE_SPEED = 260;
const WARDEN_PROJECTILE_DAMAGE = 15;
const WARDEN_PROJECTILE_COOLDOWN = 2.0;
const REINFORCED_CHASER_HP_BONUS = 10;
const REINFORCED_CHASER_KNOCKBACK = 14;
const MERCILESS_CHASER_DAMAGE_BONUS = 4;
const MERCILESS_PROJECTILE_DAMAGE_BONUS = 3;
const MERCILESS_WARDEN_SLAM_DAMAGE_BONUS = 5;
const MERCILESS_WARDEN_PROJECTILE_DAMAGE_BONUS = 4;
const ENDURING_SUPPORT_HP_BONUS = 10;
const ENDURING_SUPPORT_HEAL_BONUS = 5;

const ADAPTATION_NARRATION: Record<AdaptationId, string> = {
  "reinforced-guard":
    "Your blades never falter. Reluctantly, I harden the vanguard to endure your advance.",
  "merciless-echoes":
    "You bleed heavily, yet still you press onward. The echo remembers your wounds and strikes harder.",
  "enduring-menders":
    "You cut down my menders before they could mend the broken. Next time, they will not fall so easily.",
  "watchful-silence":
    "You move with quiet restraint. I alter nothing—only watch and remember.",
};

let currentRoom: RoomId = 1;
let isTransitioning = false;
let transitionCooldown = 0;
let runComplete = false;
let activeAdaptation: AdaptationId | null = null;
let nextAdaptation: AdaptationId | null = null;
let wardenNarration = "";
let partyMemory: PartyMemory = {
  meleeHits: 0,
  deaths: 0,
  damageTaken: 0,
  supportKills: 0,
};
let activeRoomEvent: LegalEventId = "standard-descent";
let dmState: DmState = createInitialDmState(1, {
  playerCount: 0,
  livingPlayers: 0,
  averageHpPercent: 100,
  meleeHits: 0,
  deaths: 0,
  damageTaken: 0,
  supportKills: 0,
});

const DOOR_AI_WAIT_CAP_MS = 250;

type PrefetchedDmDecision = {
  fromRoom: RoomId;
  nextRoom: RoomId;
  runToken: number;
  context: DmRequestContext;
  promise: Promise<DmState>;
  resolved: DmState | null;
};
let runToken = 0;
let prefetchedDmDecision: PrefetchedDmDecision | null = null;

const ROOMS: Record<RoomId, RoomDefinition> = {
  1: {
    id: 1,
    enemies: [
      { id: "enemy-1", type: "chaser", x: 650, y: 450 },
      { id: "enemy-2", type: "shooter", x: 200, y: 450 },
      { id: "enemy-3", type: "support", x: 400, y: 500 },
    ],
    door: {
      x: WORLD_WIDTH - 35,
      y: WORLD_HEIGHT / 2,
      width: 30,
      height: 80,
    },
    nextRoom: 2,
    playerSpawn: { x: 400, y: 300 },
  },
  2: {
    id: 2,
    enemies: [
      { id: "enemy-4", type: "chaser", x: 620, y: 180 },
      { id: "enemy-5", type: "shooter", x: 640, y: 460 },
      { id: "enemy-6", type: "support", x: 520, y: 320 },
    ],
    door: {
      x: WORLD_WIDTH - 35,
      y: 160,
      width: 30,
      height: 80,
    },
    nextRoom: 3,
    playerSpawn: { x: 100, y: 300 },
  },
  3: {
    id: 3,
    enemies: [
      { id: "enemy-7", type: "chaser", x: 580, y: 160 },
      { id: "enemy-8", type: "chaser", x: 580, y: 440 },
      { id: "enemy-9", type: "shooter", x: 680, y: 300 },
      { id: "enemy-10", type: "support", x: 500, y: 300 },
    ],
    door: {
      x: WORLD_WIDTH - 35,
      y: WORLD_HEIGHT / 2,
      width: 30,
      height: 80,
    },
    nextRoom: "boss",
    playerSpawn: { x: 100, y: 300 },
  },
  boss: {
    id: "boss",
    enemies: [
      { id: "warden-boss", type: "warden", x: 600, y: 300 },
    ],
    door: {
      x: WORLD_WIDTH - 35,
      y: WORLD_HEIGHT / 2,
      width: 30,
      height: 80,
    },
    nextRoom: null,
    playerSpawn: { x: 100, y: 300 },
  },
};

const door = {
  x: ROOMS[1].door.x,
  y: ROOMS[1].door.y,
  width: ROOMS[1].door.width,
  height: ROOMS[1].door.height,
  open: false,
};

function evaluateWardenAdaptation(memory: PartyMemory): AdaptationId {
  if (memory.deaths >= 2 || memory.damageTaken >= 150) {
    return "merciless-echoes";
  }
  if (memory.meleeHits >= 54) {
    return "reinforced-guard";
  }
  if (
    memory.supportKills >= 3 &&
    memory.deaths === 0 &&
    memory.damageTaken < 80
  ) {
    return "enduring-menders";
  }
  return "watchful-silence";
}

function getChaserMaxHp(): number {
  const base =
    activeAdaptation === "reinforced-guard"
      ? ENEMY_MAX_HP + REINFORCED_CHASER_HP_BONUS
      : ENEMY_MAX_HP;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "reinforce-guardians"
    ? base + effect.chaserHpBonus
    : base;
}

function getSupportMaxHp(): number {
  return activeAdaptation === "enduring-menders"
    ? ENEMY_MAX_HP + ENDURING_SUPPORT_HP_BONUS
    : ENEMY_MAX_HP;
}

function getSupportHealAmount(): number {
  const base =
    activeAdaptation === "enduring-menders"
      ? SUPPORT_HEAL_AMOUNT + ENDURING_SUPPORT_HEAL_BONUS
      : SUPPORT_HEAL_AMOUNT;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "silence-menders"
    ? Math.max(2, base - effect.supportHealReduction)
    : base;
}

function getEnemyKnockback(type: EnemyType): number {
  if (type === "warden") return 12;
  if (type === "chaser") {
    if (activeAdaptation === "reinforced-guard") {
      return REINFORCED_CHASER_KNOCKBACK;
    }
    const effect = getLegalEventEffect(activeRoomEvent);
    if (effect.type === "reinforce-guardians") {
      return effect.chaserKnockback;
    }
  }
  return 35;
}

function getChaserAttackDamage(): number {
  const base =
    activeAdaptation === "merciless-echoes"
      ? ENEMY_ATTACK_DAMAGE + MERCILESS_CHASER_DAMAGE_BONUS
      : ENEMY_ATTACK_DAMAGE;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "sharpen-echoes" ? base + effect.damageBonus : base;
}

function getShooterProjectileDamage(): number {
  const base =
    activeAdaptation === "merciless-echoes"
      ? PROJECTILE_DAMAGE + MERCILESS_PROJECTILE_DAMAGE_BONUS
      : PROJECTILE_DAMAGE;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "sharpen-echoes" ? base + effect.damageBonus : base;
}

function getWardenSlamDamage(): number {
  const base =
    activeAdaptation === "merciless-echoes"
      ? WARDEN_SLAM_DAMAGE + MERCILESS_WARDEN_SLAM_DAMAGE_BONUS
      : WARDEN_SLAM_DAMAGE;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "sharpen-echoes" ? base + effect.damageBonus : base;
}

function getWardenProjectileDamage(): number {
  const base =
    activeAdaptation === "merciless-echoes"
      ? WARDEN_PROJECTILE_DAMAGE + MERCILESS_WARDEN_PROJECTILE_DAMAGE_BONUS
      : WARDEN_PROJECTILE_DAMAGE;
  const effect = getLegalEventEffect(activeRoomEvent);
  return effect.type === "sharpen-echoes" ? base + effect.damageBonus : base;
}

function createEnemy(id: string, x: number, y: number): Enemy {
  const maxHp = getChaserMaxHp();

  return {
    id,
    type: "chaser",
    x,
    y,
    hp: maxHp,
    maxHp,
    speed: ENEMY_SPEED,
    attackWindup: 0,
    attackCooldown: 0,
    spawnX: x,
    spawnY: y,
  };
}

function createShooterEnemy(id: string, x: number, y: number): Enemy {
  return {
    id,
    type: "shooter",
    x,
    y,
    hp: ENEMY_MAX_HP,
    maxHp: ENEMY_MAX_HP,
    speed: ENEMY_SPEED * 0.7,
    attackWindup: 0,
    attackCooldown: 0,
    spawnX: x,
    spawnY: y,
  };
}

function createSupportEnemy(id: string, x: number, y: number): Enemy {
  const maxHp = getSupportMaxHp();

  return {
    id,
    type: "support",
    x,
    y,
    hp: maxHp,
    maxHp,
    speed: ENEMY_SPEED * 0.6,
    attackWindup: 0,
    attackCooldown: 0,
    spawnX: x,
    spawnY: y,
  };
}

function createWardenEnemy(id: string, x: number, y: number): Enemy {
  return {
    id,
    type: "warden",
    x,
    y,
    hp: WARDEN_MAX_HP,
    maxHp: WARDEN_MAX_HP,
    speed: WARDEN_SPEED,
    attackWindup: 0,
    attackCooldown: 1.0,
    spawnX: x,
    spawnY: y,
    pendingAttack: null,
  };
}

function clampPlayerPosition(player: Player) {
  player.x = Math.max(
    WALL_THICKNESS + PLAYER_HALF_SIZE,
    Math.min(player.x, WORLD_WIDTH - WALL_THICKNESS - PLAYER_HALF_SIZE)
  );

  player.y = Math.max(
    WALL_THICKNESS + PLAYER_HALF_SIZE,
    Math.min(player.y, WORLD_HEIGHT - WALL_THICKNESS - PLAYER_HALF_SIZE)
  );
}

function createEnemyFromSpawn(spawn: EnemySpawn): Enemy {
  if (spawn.type === "shooter") {
    return createShooterEnemy(spawn.id, spawn.x, spawn.y);
  }
  if (spawn.type === "support") {
    return createSupportEnemy(spawn.id, spawn.x, spawn.y);
  }
  if (spawn.type === "warden") {
    return createWardenEnemy(spawn.id, spawn.x, spawn.y);
  }
  return createEnemy(spawn.id, spawn.x, spawn.y);
}

function isPlayerInDoor(player: Player): boolean {
  return (
    Math.abs(player.x - door.x) <= door.width / 2 + PLAYER_HALF_SIZE &&
    Math.abs(player.y - door.y) <= door.height / 2 + PLAYER_HALF_SIZE
  );
}

function buildPartySummary(): PartySummary {
  const playerCount = players.size;
  let livingPlayers = 0;
  let hpRatioSum = 0;

  for (const player of players.values()) {
    if (player.hp > 0) {
      livingPlayers += 1;
    }
    hpRatioSum += player.maxHp > 0 ? Math.max(0, player.hp) / player.maxHp : 0;
  }

  const averageHpPercent =
    playerCount > 0 ? Math.round((hpRatioSum / playerCount) * 100) : 100;

  return {
    playerCount,
    livingPlayers,
    averageHpPercent,
    meleeHits: partyMemory.meleeHits,
    deaths: partyMemory.deaths,
    damageTaken: partyMemory.damageTaken,
    supportKills: partyMemory.supportKills,
  };
}

function applyRoomLoad(roomId: RoomId, repositionPlayers = true) {
  const room = ROOMS[roomId];
  currentRoom = roomId;
  prefetchedDmDecision = null;

  enemies.clear();
  projectiles.clear();
  defeatedEnemies.clear();
  attackBuffers.clear();

  for (const spawn of room.enemies) {
    enemies.set(spawn.id, createEnemyFromSpawn(spawn));
  }

  door.x = room.door.x;
  door.y = room.door.y;
  door.width = room.door.width;
  door.height = room.door.height;
  door.open = false;

  if (repositionPlayers) {
    const totalPlayers = players.size;
    let i = 0;

    for (const player of players.values()) {
      player.x = room.playerSpawn.x;
      player.y = room.playerSpawn.y + (i - (totalPlayers - 1) / 2) * 40;
      player.dashTimer = 0;
      player.dashDx = 0;
      player.dashDy = 0;
      player.dx = 0;
      player.dy = 0;
      clampPlayerPosition(player);
      i++;
    }
  }

  transitionCooldown = TRANSITION_COOLDOWN;
}

function loadRoom(roomId: RoomId, repositionPlayers = true) {
  if (isTransitioning) return;
  isTransitioning = true;

  try {
    applyRoomLoad(roomId, repositionPlayers);
  } finally {
    isTransitioning = false;
  }
}

function ensurePrefetchedDmDecision(nextRoomId: RoomId): PrefetchedDmDecision {
  if (
    prefetchedDmDecision &&
    prefetchedDmDecision.fromRoom === currentRoom &&
    prefetchedDmDecision.nextRoom === nextRoomId &&
    prefetchedDmDecision.runToken === runToken
  ) {
    return prefetchedDmDecision;
  }

  const context: DmRequestContext = {
    fromRoom: currentRoom,
    nextRoom: nextRoomId,
    activeAdaptation,
    partySummary: buildPartySummary(),
    allowedEventIds: Object.keys(LEGAL_EVENTS_MAP) as LegalEventId[],
  };

  const entry: PrefetchedDmDecision = {
    fromRoom: currentRoom,
    nextRoom: nextRoomId,
    runToken,
    context,
    promise: Promise.resolve(dmState),
    resolved: null,
  };

  entry.promise = requestDungeonMasterDecision(context).then((decision) => {
    entry.resolved = decision;
    return decision;
  });

  prefetchedDmDecision = entry;
  return entry;
}

async function waitForDoorDecision(
  entry: PrefetchedDmDecision
): Promise<DmState | null> {
  if (entry.resolved) {
    return entry.resolved;
  }

  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race<DmState | null>([
      entry.promise,
      new Promise<null>((resolve) => {
        waitTimer = setTimeout(() => resolve(null), DOOR_AI_WAIT_CAP_MS);
      }),
    ]);
  } finally {
    if (waitTimer !== null) {
      clearTimeout(waitTimer);
    }
  }
}

async function transitionToNextRoom(nextRoomId: RoomId) {
  if (isTransitioning) return;
  isTransitioning = true;
  door.open = false;
  projectiles.clear();

  try {
    const expectedRunToken = runToken;
    const entry = ensurePrefetchedDmDecision(nextRoomId);
    prefetchedDmDecision = null;

    const settled = await waitForDoorDecision(entry);
    if (settled) {
      activeRoomEvent = settled.eventId;
      dmState = settled;
      applyRoomLoad(nextRoomId, true);
      return;
    }

    const immediate = createFallbackDmState(entry.context, "AI pending");
    activeRoomEvent = immediate.eventId;
    dmState = immediate;
    applyRoomLoad(nextRoomId, true);

    void entry.promise.then((lateDecision) => {
      if (
        runToken !== expectedRunToken ||
        currentRoom !== nextRoomId ||
        runComplete
      ) {
        return;
      }

      if (lateDecision.source === "ai") {
        dmState = {
          ...dmState,
          eventId: activeRoomEvent,
          eventDescription: LEGAL_EVENTS_MAP[activeRoomEvent].description,
          narration: lateDecision.narration,
          source: "ai",
          fallbackReason: null,
        };
      } else {
        dmState = {
          ...dmState,
          fallbackReason: lateDecision.fallbackReason,
        };
      }
    });
  } finally {
    isTransitioning = false;
  }
}

function applyDamageToPlayer(player: Player, amount: number) {
  if (player.hp <= 0 || amount <= 0) return;

  const dealt = Math.min(player.hp, amount);
  player.hp -= dealt;

  if (!runComplete) {
    partyMemory.damageTaken += dealt;
  }

  if (player.hp <= 0) {
    player.hp = 0;
    player.respawnTimer = 2;
    attackBuffers.delete(player);
    if (!runComplete) {
      partyMemory.deaths += 1;
    }
  }
}

function completeRun() {
  if (runComplete) return;
  runComplete = true;
  projectiles.clear();

  const chosen = evaluateWardenAdaptation(partyMemory);
  nextAdaptation = chosen;
  wardenNarration = ADAPTATION_NARRATION[chosen];
}

function startNextRun() {
  if (!runComplete || isTransitioning) return;

  runToken += 1;
  prefetchedDmDecision = null;
  activeAdaptation = nextAdaptation;
  nextAdaptation = null;
  runComplete = false;
  attackBuffers.clear();
  partyMemory = {
    meleeHits: 0,
    deaths: 0,
    damageTaken: 0,
    supportKills: 0,
  };

  for (const player of players.values()) {
    player.hp = player.maxHp;
    player.respawnTimer = 0;
    player.attackCooldown = 0;
    player.dashCooldown = 0;
  }

  activeRoomEvent = "standard-descent";
  dmState = createInitialDmState(1, buildPartySummary());
  loadRoom(1, true);
}

activeRoomEvent = "standard-descent";
dmState = createInitialDmState(1, buildPartySummary());
loadRoom(1, false);
transitionCooldown = 0;

function executePlayerAttack(player: Player, angle: number) {
  player.attackCooldown = ATTACK_COOLDOWN;

  const attackX = player.x + Math.cos(angle) * (ATTACK_RANGE / 2);
  const attackY = player.y + Math.sin(angle) * (ATTACK_RANGE / 2);

  for (const enemy of enemies.values()) {
    const distance = Math.hypot(enemy.x - attackX, enemy.y - attackY);
    const hitRadius = ATTACK_RANGE / 2 + (enemy.type === "warden" ? 30 : 20);

    if (distance <= hitRadius) {
      enemy.hp -= ATTACK_DAMAGE;
      if (!runComplete) {
        partyMemory.meleeHits += 1;
      }

      const knockbackAngle = Math.atan2(
        enemy.y - player.y,
        enemy.x - player.x
      );
      const knockbackDistance = getEnemyKnockback(enemy.type);

      enemy.x += Math.cos(knockbackAngle) * knockbackDistance;
      enemy.y += Math.sin(knockbackAngle) * knockbackDistance;

      if (enemy.hp <= 0) {
        enemies.delete(enemy.id);
        defeatedEnemies.add(enemy.id);

        if (enemy.type === "support" && !runComplete) {
          partyMemory.supportKills += 1;
        }

        if (enemy.type === "warden") {
          completeRun();
        }
      }
    }
  }
}

function getLowestFreePlayerSlot(): number {
  const usedSlots = new Set<number>();
  for (const player of players.values()) {
    usedSlots.add(player.slot);
  }
  let slot = 0;
  while (usedSlots.has(slot)) {
    slot += 1;
  }
  return slot;
}

function normalizeInputDirection(
  rawDx: number,
  rawDy: number
): { dx: number; dy: number } {
  const dx = Math.sign(rawDx);
  const dy = Math.sign(rawDy);
  if (dx !== 0 && dy !== 0) {
    return { dx: dx * Math.SQRT1_2, dy: dy * Math.SQRT1_2 };
  }
  return { dx, dy };
}

io.on("connection", (socket) => {
  const spawn = ROOMS[currentRoom].playerSpawn;
  const newPlayer: Player = {
    slot: getLowestFreePlayerSlot(),
    x: spawn.x,
    y: spawn.y,
    dx: 0,
    dy: 0,
    hp: PLAYER_MAX_HP,
    maxHp: PLAYER_MAX_HP,
    attackCooldown: 0,
    dashCooldown: 0,
    dashTimer: 0,
    dashDx: 0,
    dashDy: 0,
    respawnTimer: 0,
  };
  clampPlayerPosition(newPlayer);
  players.set(socket.id, newPlayer);

  if (currentRoom === 1 && dmState.room === 1) {
    dmState = {
      ...dmState,
      observedSummary: buildPartySummary(),
    };
  }

  socket.on("input", (input: { dx: number; dy: number }) => {
    const player = players.get(socket.id);
    if (!player) return;

    const { dx, dy } = normalizeInputDirection(input.dx, input.dy);
    player.dx = dx;
    player.dy = dy;
  });

  socket.on("attack", (input: { angle: number }) => {
    const player = players.get(socket.id);
    if (!player || player.hp <= 0) return;
    if (!Number.isFinite(input?.angle)) return;

    if (player.attackCooldown <= 0) {
      attackBuffers.delete(player);
      executePlayerAttack(player, input.angle);
      return;
    }

    if (player.attackCooldown <= ATTACK_BUFFER_SEC) {
      attackBuffers.set(player, {
        angle: input.angle,
        timer: ATTACK_BUFFER_EXPIRE_SEC,
      });
    }
  });

    socket.on("dash", (input: { dx: number; dy: number }) => {
    const player = players.get(socket.id);

    if (!player || player.hp <= 0) return;
    if (player.dashCooldown > 0) return;

    const { dx, dy } = normalizeInputDirection(input.dx, input.dy);

    if (dx === 0 && dy === 0) return;

    player.dashDx = dx;
    player.dashDy = dy;
    player.dashTimer = DASH_DURATION;
    player.dashCooldown = DASH_COOLDOWN;
  });

  socket.on("restartRun", () => {
    if (!runComplete) return;
    startNextRun();
  });

  socket.on("disconnect", () => {
    const player = players.get(socket.id);
    if (player) {
      attackBuffers.delete(player);
    }
    players.delete(socket.id);
  });
});

setInterval(() => {
  const deltaTime = 1 / TICK;

  for (const player of players.values()) {

  if (player.hp <= 0) {
    player.respawnTimer -= deltaTime;

    if (player.respawnTimer <= 0) {
      const spawn = ROOMS[currentRoom].playerSpawn;
      player.hp = player.maxHp;
      player.x = spawn.x;
      player.y = spawn.y;
      player.dx = 0;
      player.dy = 0;
      clampPlayerPosition(player);
    }
  } else {
    if (player.dashTimer > 0) {
      player.x += (player.dashDx * DASH_SPEED) / TICK;
      player.y += (player.dashDy * DASH_SPEED) / TICK;

      player.dashTimer -= deltaTime;
    } else {
      player.x += (player.dx * SPEED) / TICK;
      player.y += (player.dy * SPEED) / TICK;
    }

    clampPlayerPosition(player);
  }

    if (player.attackCooldown > 0) {
      player.attackCooldown = Math.max(0, player.attackCooldown - deltaTime);
      if (player.attackCooldown < 1e-6) player.attackCooldown = 0;
    }

    const buffered = attackBuffers.get(player);
    if (buffered) {
      if (player.hp <= 0) {
        attackBuffers.delete(player);
      } else {
        buffered.timer -= deltaTime;
        if (player.attackCooldown <= 0 && buffered.timer >= 0) {
          attackBuffers.delete(player);
          executePlayerAttack(player, buffered.angle);
        } else if (buffered.timer <= 0) {
          attackBuffers.delete(player);
        }
      }
    }

    if (player.dashCooldown > 0) {
      player.dashCooldown = Math.max(0, player.dashCooldown - deltaTime);
      if (player.dashCooldown < 1e-6) player.dashCooldown = 0;
    }

    for (const enemy of enemies.values()) {
      const distance = Math.hypot(enemy.x - player.x, enemy.y - player.y);
    }
  }

  for (const enemy of enemies.values()) {
    if (enemy.type !== "chaser") continue;

  let nearestPlayer: Player | null = null;
  let nearestDistance = Number.MAX_SAFE_INTEGER;

  for (const player of players.values()) {
    if (player.hp <= 0) continue;
    const distance = Math.hypot(player.x - enemy.x, player.y - enemy.y);

    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestPlayer = player;
    }
  }

  if (enemy.attackCooldown > 0) {
    enemy.attackCooldown -= deltaTime;
  }

  if (nearestPlayer && nearestPlayer.hp > 0) {
    const distance = nearestDistance;

    if (enemy.attackWindup > 0) {
      enemy.attackWindup -= deltaTime;

      if (enemy.attackWindup <= 0) {
        if (distance <= ENEMY_ATTACK_RANGE) {
          applyDamageToPlayer(nearestPlayer, getChaserAttackDamage());
        }

        enemy.attackCooldown = ENEMY_ATTACK_COOLDOWN;
      }
    } else if (
      distance <= ENEMY_ATTACK_RANGE &&
      enemy.attackCooldown <= 0
    ) {
      enemy.attackWindup = ENEMY_ATTACK_WINDUP;
    } else if (distance > 30) {
      const angle = Math.atan2(
        nearestPlayer.y - enemy.y,
        nearestPlayer.x - enemy.x
      );

      enemy.x += (Math.cos(angle) * enemy.speed) / TICK;
      enemy.y += (Math.sin(angle) * enemy.speed) / TICK;
    }
  }
}

  
for (const enemy of enemies.values()) {
  if (enemy.type !== "shooter") continue;

  let nearestPlayer: Player | null = null;
  let nearestDistance = Number.MAX_SAFE_INTEGER;

  for (const player of players.values()) {
    if (player.hp <= 0) continue;
    const distance = Math.hypot(player.x - enemy.x, player.y - enemy.y);

    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestPlayer = player;
    }
  }

  if (!nearestPlayer || nearestPlayer.hp <= 0) continue;

  if (enemy.attackCooldown > 0) {
    enemy.attackCooldown -= deltaTime;
  }

  const angle = Math.atan2(
    nearestPlayer.y - enemy.y,
    nearestPlayer.x - enemy.x
  );

  if (nearestDistance < SHOOTER_PREFERRED_DISTANCE) {
    enemy.x -= (Math.cos(angle) * enemy.speed) / TICK;
    enemy.y -= (Math.sin(angle) * enemy.speed) / TICK;
  } else if (nearestDistance > SHOOTER_PREFERRED_DISTANCE + 60) {
    enemy.x += (Math.cos(angle) * enemy.speed) / TICK;
    enemy.y += (Math.sin(angle) * enemy.speed) / TICK;
  }

  if (
    nearestDistance <= 350 &&
    enemy.attackCooldown <= 0 &&
    enemy.attackWindup <= 0
  ) {
    enemy.attackWindup = 0.5;
  }

  if (enemy.attackWindup > 0) {
    enemy.attackWindup -= deltaTime;

   if (enemy.attackWindup <= 0) {
    const newProjectileId = `projectile-${nextProjectileId++}`;

      projectiles.set(newProjectileId, {
        id: newProjectileId,
        x: enemy.x,
        y: enemy.y,
        dx: Math.cos(angle),
        dy: Math.sin(angle),
        speed: PROJECTILE_SPEED,
        damage: getShooterProjectileDamage(),
      });

    enemy.attackCooldown = 1.5;
    }
  }
}

for (const [id, projectile] of projectiles) {
  projectile.x += (projectile.dx * projectile.speed) / TICK;
  projectile.y += (projectile.dy * projectile.speed) / TICK;

  for (const player of players.values()) {
    const distance = Math.hypot(
      player.x - projectile.x,
      player.y - projectile.y
    );

    if (distance <= PROJECTILE_RADIUS + 15 && player.hp > 0) {
      applyDamageToPlayer(player, projectile.damage);

      projectiles.delete(id);
      break;
    }
  }

  const isOffscreen =
    projectile.x < -50 ||
    projectile.x > 850 ||
    projectile.y < -50 ||
    projectile.y > 650;

  if (isOffscreen) {
    projectiles.delete(id);
  }
}

for (const supportEnemy of enemies.values()) {
  if (supportEnemy.type !== "support") continue;

  let damagedTarget: Enemy | null = null;
  let damagedDistance = Number.MAX_SAFE_INTEGER;
  let nearestAlly: Enemy | null = null;
  let nearestAllyDistance = Number.MAX_SAFE_INTEGER;

  for (const otherEnemy of enemies.values()) {
    if (otherEnemy.id === supportEnemy.id) continue;

    const distance = Math.hypot(
      otherEnemy.x - supportEnemy.x,
      otherEnemy.y - supportEnemy.y
    );

    if (otherEnemy.hp < otherEnemy.maxHp && distance < damagedDistance) {
      damagedDistance = distance;
      damagedTarget = otherEnemy;
    }

    if (distance < nearestAllyDistance) {
      nearestAllyDistance = distance;
      nearestAlly = otherEnemy;
    }
  }

  const moveTarget = damagedTarget ?? nearestAlly;
  const moveDistance = damagedTarget ? damagedDistance : nearestAllyDistance;

  if (moveTarget && moveDistance > 100) {
    const angle = Math.atan2(
      moveTarget.y - supportEnemy.y,
      moveTarget.x - supportEnemy.x
    );

    supportEnemy.x += (Math.cos(angle) * supportEnemy.speed) / TICK;
    supportEnemy.y += (Math.sin(angle) * supportEnemy.speed) / TICK;
  }

  if (supportEnemy.attackWindup > 0) {
    supportEnemy.attackWindup -= deltaTime;

    if (supportEnemy.attackWindup <= 0) {
      let healTarget: Enemy | null = null;
      let healTargetDistance = Number.MAX_SAFE_INTEGER;

      for (const otherEnemy of enemies.values()) {
        if (otherEnemy.id === supportEnemy.id) continue;
        if (otherEnemy.hp >= otherEnemy.maxHp) continue;

        const distance = Math.hypot(
          otherEnemy.x - supportEnemy.x,
          otherEnemy.y - supportEnemy.y
        );

        if (
          distance <= SUPPORT_HEAL_RANGE &&
          distance < healTargetDistance
        ) {
          healTargetDistance = distance;
          healTarget = otherEnemy;
        }
      }

      if (healTarget) {
        healTarget.hp = Math.min(
          healTarget.maxHp,
          healTarget.hp + getSupportHealAmount()
        );

        supportEnemy.attackCooldown = SUPPORT_HEAL_COOLDOWN;

        io.emit("enemyHealed", {
          enemyId: healTarget.id,
          healerId: supportEnemy.id,
        });
      }
    }

    continue;
  }

  if (supportEnemy.attackCooldown > 0) {
    supportEnemy.attackCooldown -= deltaTime;
    continue;
  }

  let damagedAlly: Enemy | null = null;
  let damagedAllyDistance = Number.MAX_SAFE_INTEGER;

  for (const otherEnemy of enemies.values()) {
    if (otherEnemy.id === supportEnemy.id) continue;
    if (otherEnemy.hp >= otherEnemy.maxHp) continue;

    const distance = Math.hypot(
      otherEnemy.x - supportEnemy.x,
      otherEnemy.y - supportEnemy.y
    );

    if (
      distance <= SUPPORT_HEAL_RANGE &&
      distance < damagedAllyDistance
    ) {
      damagedAllyDistance = distance;
      damagedAlly = otherEnemy;
    }
  }

  if (damagedAlly) {
    supportEnemy.attackWindup = SUPPORT_HEAL_WINDUP;
  }
}

for (const warden of enemies.values()) {
  if (warden.type !== "warden") continue;

  let nearestPlayer: Player | null = null;
  let nearestDistance = Number.MAX_SAFE_INTEGER;

  for (const player of players.values()) {
    if (player.hp <= 0) continue;
    const distance = Math.hypot(player.x - warden.x, player.y - warden.y);

    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestPlayer = player;
    }
  }

  if (warden.attackCooldown > 0) {
    warden.attackCooldown -= deltaTime;
  }

  if (warden.attackWindup > 0) {
    warden.attackWindup -= deltaTime;

    if (warden.attackWindup <= 0) {
      if (warden.pendingAttack === "slam") {
        for (const player of players.values()) {
          if (player.hp <= 0) continue;
          const distance = Math.hypot(player.x - warden.x, player.y - warden.y);

          if (distance <= WARDEN_SLAM_RANGE) {
            applyDamageToPlayer(player, getWardenSlamDamage());
          }
        }

        warden.attackCooldown = WARDEN_SLAM_COOLDOWN;
      } else if (warden.pendingAttack === "projectile") {
        if (nearestPlayer) {
          const angle = Math.atan2(
            nearestPlayer.y - warden.y,
            nearestPlayer.x - warden.x
          );
          const newProjectileId = `projectile-${nextProjectileId++}`;

          projectiles.set(newProjectileId, {
            id: newProjectileId,
            x: warden.x,
            y: warden.y,
            dx: Math.cos(angle),
            dy: Math.sin(angle),
            speed: WARDEN_PROJECTILE_SPEED,
            damage: getWardenProjectileDamage(),
          });
        }

        warden.attackCooldown = WARDEN_PROJECTILE_COOLDOWN;
      }

      warden.pendingAttack = null;
      warden.attackWindup = 0;
    }

    continue;
  }

  if (!nearestPlayer) continue;

  if (warden.attackCooldown <= 0) {
    if (nearestDistance <= WARDEN_SLAM_RANGE) {
      warden.pendingAttack = "slam";
      warden.attackWindup = WARDEN_SLAM_WINDUP;
      continue;
    } else if (nearestDistance <= WARDEN_PROJECTILE_RANGE) {
      warden.pendingAttack = "projectile";
      warden.attackWindup = WARDEN_PROJECTILE_WINDUP;
      continue;
    }
  }

  if (nearestDistance > 45) {
    const angle = Math.atan2(
      nearestPlayer.y - warden.y,
      nearestPlayer.x - warden.x
    );

    warden.x += (Math.cos(angle) * warden.speed) / TICK;
    warden.y += (Math.sin(angle) * warden.speed) / TICK;
  }
}

for (const enemy of enemies.values()) {
  const halfSize = enemy.type === "warden" ? WARDEN_HALF_SIZE : 14;

  enemy.x = Math.max(
    WALL_THICKNESS + halfSize,
    Math.min(enemy.x, WORLD_WIDTH - WALL_THICKNESS - halfSize)
  );

  enemy.y = Math.max(
    WALL_THICKNESS + halfSize,
    Math.min(enemy.y, WORLD_HEIGHT - WALL_THICKNESS - halfSize)
  );
}

  if (transitionCooldown > 0) {
    transitionCooldown = Math.max(0, transitionCooldown - deltaTime);
  }

  const roomDef = ROOMS[currentRoom];
  door.open =
    !isTransitioning &&
    enemies.size === 0 &&
    roomDef.enemies.every((spawn) => defeatedEnemies.has(spawn.id));

  if (currentRoom === "boss" && door.open && !runComplete) {
    completeRun();
  }

  if (door.open && !isTransitioning && roomDef.nextRoom !== null) {
    void ensurePrefetchedDmDecision(roomDef.nextRoom);
  }

  if (
    door.open &&
    !isTransitioning &&
    transitionCooldown <= 0 &&
    roomDef.nextRoom !== null
  ) {
    for (const player of players.values()) {
      if (player.hp <= 0) continue;
      if (isPlayerInDoor(player)) {
        void transitionToNextRoom(roomDef.nextRoom);
        break;
      }
    }
  }

io.emit("state", {
  currentRoom,
  players: Object.fromEntries(players),
  enemies: Object.fromEntries(enemies),
  projectiles: Object.fromEntries(projectiles),
  door,
  runComplete,
  victory: runComplete,
  activeAdaptation,
  selectedAdaptation: runComplete ? nextAdaptation : activeAdaptation,
  wardenNarration,
  partyMemory,
  dm: dmState,
});
}, 1000 / TICK);

const PORT = Number(process.env.PORT) || 3001;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`server on 0.0.0.0:${PORT}`);
});