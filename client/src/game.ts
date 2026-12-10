import Phaser from "phaser";
import { io } from "socket.io-client";
import { EffectsManager, preloadEffects } from "./effects";
import { RoomDecorManager } from "./roomDecor";
import { updateGameUi } from "./ui";

const SERVER_URL =
  (import.meta.env.VITE_SERVER_URL as string | undefined)
    ?.trim()
    .replace(/\/+$/, "") || "http://localhost:3001";
const socket = io(SERVER_URL);

type PlayerState = {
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

type EnemyType = "chaser" | "shooter" | "support" | "warden";

type AdaptationId =
  | "reinforced-guard"
  | "merciless-echoes"
  | "enduring-menders"
  | "watchful-silence";

type PartyMemoryState = {
  meleeHits: number;
  deaths: number;
  damageTaken: number;
  supportKills: number;
};

type WardenAttackType = "slam" | "projectile";

type EnemyState = {
  id: string;
  type: EnemyType | (string & {});
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attackWindup: number;
  pendingAttack?: WardenAttackType | null;
};

const WARDEN_SLAM_RANGE = 85;
const WARDEN_SLAM_WINDUP = 0.8;
const WARDEN_PROJECTILE_WINDUP = 0.7;
const PLAYER_ATTACK_COOLDOWN_MS = 400;

type ProjectileState = {
  id: string;
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  speed?: number;
  damage?: number;
};

type DoorState = {
  x: number;
  y: number;
  width: number;
  height: number;
  open: boolean;
};

type DmPartySummary = {
  playerCount: number;
  livingPlayers: number;
  averageHpPercent: number;
  meleeHits: number;
  deaths: number;
  damageTaken: number;
  supportKills: number;
};

type DmState = {
  room: number | "boss";
  observedSummary: DmPartySummary;
  eventId: string;
  eventDescription: string;
  narration: string;
  source: "ai" | "fallback";
  fallbackReason: string | null;
};

type GameState = {
  currentRoom?: number | "boss";
  players: Record<string, PlayerState>;
  enemies: Record<string, EnemyState>;
  projectiles?: Record<string, ProjectileState>;
  door?: DoorState;
  runComplete?: boolean;
  victory?: boolean;
  activeAdaptation?: AdaptationId | null;
  selectedAdaptation?: AdaptationId | null;
  wardenNarration?: string;
  partyMemory?: PartyMemoryState;
  dm?: DmState;
};

function getFloorFrame(col: number, row: number): number {
  const hash = (col * 37 + row * 91 + col * row * 13) & 31;
  if (hash === 7) return 3;
  if (hash % 7 === 0) return 2;
  if (hash % 3 === 0) return 1;
  return 0;
}

type FacingDir = "down" | "up" | "left" | "right";
type PlayerRoleKey = "player-vanguard" | "player-strider";

const DIR_ROW: Record<FacingDir, number> = {
  down: 0,
  up: 1,
  left: 2,
  right: 3,
};

const DIR_ANGLE: Record<FacingDir, number> = {
  down: Math.PI / 2,
  up: -Math.PI / 2,
  left: Math.PI,
  right: 0,
};

function getFacingFromVector(
  vx: number,
  vy: number,
  fallback: FacingDir
): FacingDir {
  if (Math.hypot(vx, vy) < 0.05) return fallback;
  if (Math.abs(vx) >= Math.abs(vy)) {
    return vx < 0 ? "left" : "right";
  }
  return vy < 0 ? "up" : "down";
}

function getOverheadHpColor(ratio: number): number {
  if (ratio <= 0.3) return 0xef5362;
  if (ratio <= 0.55) return 0xf0be42;
  return 0x45e089;
}

const playerSprites = new Map<string, Phaser.GameObjects.Sprite>();
const playerShadows = new Map<string, Phaser.GameObjects.Ellipse>();
const playerHealthBarBgs = new Map<string, Phaser.GameObjects.Rectangle>();
const playerHealthBars = new Map<string, Phaser.GameObjects.Rectangle>();
const playerLastHp = new Map<string, number>();
const playerLastAttackCd = new Map<string, number>();
let localPlayerRing: Phaser.GameObjects.Ellipse | null = null;

const ENEMY_SPRITE_KEYS: Partial<Record<string, string>> = {
  chaser: "enemy-chaser",
  shooter: "enemy-shooter",
  support: "enemy-support",
  warden: "boss-warden",
};

const enemySprites = new Map<
  string,
  Phaser.GameObjects.Sprite | Phaser.GameObjects.Rectangle
>();
const enemyShadows = new Map<string, Phaser.GameObjects.Ellipse>();
const enemyHealthBarBgs = new Map<string, Phaser.GameObjects.Rectangle>();
const enemyHealthBars = new Map<string, Phaser.GameObjects.Rectangle>();
const enemyLastHp = new Map<string, number>();

let doorGlow: Phaser.GameObjects.Ellipse | null = null;
let doorSprite: Phaser.GameObjects.Image | null = null;
let doorIsOpen: boolean | null = null;

class Main extends Phaser.Scene {
  keys!: Record<string, Phaser.Input.Keyboard.Key>;
  lastState: GameState | null = null;
  effects: EffectsManager | null = null;
  roomDecor: RoomDecorManager | null = null;
  lastRoom: number | "boss" | null = null;
  wardenPrevId: string | null = null;
  wardenPrevPending: WardenAttackType | null = null;
  wardenPrevWindup = 0;
  localAttackCooldownUntil = 0;
  localPredictedSlashUntil = 0;
  localLastClickAngle: number | null = null;
  isPointerAttackHeld = false;
  followedPlayerId: string | null = null;
  wardenTelegraphGfx: Phaser.GameObjects.Graphics | null = null;

  preload() {
    this.load.spritesheet("env-floor", "/assets/environment/env-floor-sheet.png", {
      frameWidth: 16,
      frameHeight: 16,
    });
    this.load.spritesheet("env-wall", "/assets/environment/env-wall-sheet.png", {
      frameWidth: 16,
      frameHeight: 16,
    });
    this.load.image("env-door-locked", "/assets/environment/env-door-locked.png");
    this.load.image("env-door-open", "/assets/environment/env-door-open.png");
    this.load.spritesheet("env-torch", "/assets/environment/env-torch-sheet.png", {
      frameWidth: 8,
      frameHeight: 12,
    });
    this.load.spritesheet(
      "player-vanguard",
      "/assets/players/player-vanguard-sheet.png",
      { frameWidth: 24, frameHeight: 24 }
    );
    this.load.spritesheet(
      "player-strider",
      "/assets/players/player-strider-sheet.png",
      { frameWidth: 24, frameHeight: 24 }
    );
    this.load.spritesheet(
      "enemy-chaser",
      "/assets/enemies/enemy-chaser-sheet.png",
      { frameWidth: 24, frameHeight: 24 }
    );
    this.load.spritesheet(
      "enemy-shooter",
      "/assets/enemies/enemy-shooter-sheet.png",
      { frameWidth: 24, frameHeight: 24 }
    );
    this.load.spritesheet(
      "enemy-support",
      "/assets/enemies/enemy-support-sheet.png",
      { frameWidth: 24, frameHeight: 24 }
    );
    this.load.spritesheet(
      "boss-warden",
      "/assets/boss/boss-warden-sheet.png",
      { frameWidth: 48, frameHeight: 48 }
    );
    preloadEffects(this);
  }

  create() {
    this.keys = this.input.keyboard!.addKeys(
      "W,A,S,D,SHIFT,R"
    ) as Record<string, Phaser.Input.Keyboard.Key>;

    for (let row = 0; row < 19; row++) {
      for (let col = 0; col < 25; col++) {
        this.add
          .image(col * 32, row * 32, "env-floor", getFloorFrame(col, row))
          .setOrigin(0, 0)
          .setScale(2)
          .setDepth(0);
      }
    }

    for (let col = 0; col < 25; col++) {
      this.add
        .image(col * 32, 0, "env-wall", 0)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(20);
      this.add
        .image(col * 32, 568, "env-wall", 1)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(20);
    }

    for (let row = 0; row < 17; row++) {
      this.add
        .image(0, 20 + row * 32, "env-wall", 2)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(20);
      this.add
        .image(768, 20 + row * 32, "env-wall", 3)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(20);
    }

    this.add
      .image(0, 548, "env-wall", 2)
      .setOrigin(0, 0)
      .setScale(2)
      .setDepth(20);
    this.add
      .image(768, 548, "env-wall", 3)
      .setOrigin(0, 0)
      .setScale(2)
      .setDepth(20);

    for (const [cx, cy] of [
      [0, 0],
      [780, 0],
      [0, 580],
      [780, 580],
    ]) {
      this.add
        .image(cx, cy, "env-wall", 4)
        .setOrigin(0, 0)
        .setScale(2)
        .setDepth(21);
    }

    if (!this.anims.exists("torch-flicker")) {
      this.anims.create({
        key: "torch-flicker",
        frames: this.anims.generateFrameNumbers("env-torch", {
          start: 0,
          end: 2,
        }),
        frameRate: 6,
        repeat: -1,
      });
    }

    for (const tx of [160, 320, 480, 640]) {
      this.add
        .sprite(tx, 14, "env-torch")
        .setScale(2)
        .setDepth(22)
        .play("torch-flicker");
    }

    doorGlow = this.add.ellipse(749, 300, 42, 76, 0xc93446, 0.18).setDepth(2);
    doorSprite = this.add
      .image(765, 300, "env-door-locked")
      .setScale(2)
      .setDepth(19);
    doorIsOpen = false;

    for (const role of ["player-vanguard", "player-strider"] as const) {
      for (const dir of ["down", "up", "left", "right"] as const) {
        const rowStart = DIR_ROW[dir] * 8;
        const idleKey = `${role}-idle-${dir}`;
        if (!this.anims.exists(idleKey)) {
          this.anims.create({
            key: idleKey,
            frames: this.anims.generateFrameNumbers(role, {
              frames: [rowStart + 0, rowStart + 1],
            }),
            frameRate: 3,
            repeat: -1,
          });
        }
        const walkKey = `${role}-walk-${dir}`;
        if (!this.anims.exists(walkKey)) {
          this.anims.create({
            key: walkKey,
            frames: this.anims.generateFrameNumbers(role, {
              frames: [rowStart + 2, rowStart + 3, rowStart + 4, rowStart + 3],
            }),
            frameRate: 9,
            repeat: -1,
          });
        }
      }
    }

    localPlayerRing = this.add
      .ellipse(0, 0, 32, 14)
      .setFillStyle(0x000000, 0)
      .setStrokeStyle(1.5, 0xf5c85b, 0.55)
      .setDepth(9.2)
      .setVisible(false);

    for (const key of Object.values(ENEMY_SPRITE_KEYS)) {
      if (!key) continue;
      const isBoss = key === "boss-warden";
      const idleKey = `${key}-idle`;
      if (!this.anims.exists(idleKey)) {
        this.anims.create({
          key: idleKey,
          frames: this.anims.generateFrameNumbers(key, {
            frames: [0, 1],
          }),
          frameRate: isBoss ? 2.5 : 3,
          repeat: -1,
        });
      }
      const moveKey = `${key}-move`;
      if (!this.anims.exists(moveKey)) {
        this.anims.create({
          key: moveKey,
          frames: this.anims.generateFrameNumbers(key, {
            frames: [1, 0, 2, 0],
          }),
          frameRate: isBoss ? 5 : 7,
          repeat: -1,
        });
      }
    }

    this.wardenTelegraphGfx = this.add.graphics().setDepth(3);

    this.effects = new EffectsManager(this);
    this.roomDecor = new RoomDecorManager(this);

    const applyViewportCamera = (width: number, height: number) => {
      const safeW = Math.max(1, width);
      const safeH = Math.max(1, height);
      const zoom = Math.max((safeW + 2) / 800, (safeH + 2) / 600);
      this.cameras.main.setBounds(0, 0, 800, 600);
      this.cameras.main.setZoom(zoom);
      if (!this.followedPlayerId) {
        this.cameras.main.centerOn(400, 300);
      }
      this.effects?.setViewportSize(safeW, safeH);
    };

    applyViewportCamera(this.scale.width, this.scale.height);

    const handleResize = (gameSize: Phaser.Structs.Size) => {
      applyViewportCamera(gameSize.width, gameSize.height);
    };
    this.scale.on("resize", handleResize);
    this.events.once("shutdown", () => {
      this.scale.off("resize", handleResize);
    });

    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (!pointer.leftButtonDown()) {
        return;
      }

      this.isPointerAttackHeld = true;
      this.attemptLocalAttack(pointer, true);
    });

    this.input.on("pointerup", (pointer: Phaser.Input.Pointer) => {
      if (!pointer.leftButtonDown()) {
        this.isPointerAttackHeld = false;
      }
    });

    this.input.on("pointerupoutside", () => {
      this.isPointerAttackHeld = false;
    });

    this.game.events.on("blur", () => {
      this.isPointerAttackHeld = false;
    });

    socket.on("state", (state: GameState) => {
      const roomChanged =
        this.lastRoom !== null &&
        state.currentRoom !== undefined &&
        state.currentRoom !== this.lastRoom;

      if (state.currentRoom !== undefined) {
        this.lastRoom = state.currentRoom;
      }
      this.roomDecor?.setRoom(state.currentRoom);
      if (roomChanged) {
        this.effects?.triggerRoomTransition();
      }

      this.lastState = state;

      this.updatePlayers(state.players);
      this.updateEnemies(state.enemies, state.players, roomChanged);
      this.effects?.syncProjectiles(state.projectiles ?? {});
      const activeWarden =
        Object.values(state.enemies).find((enemy) => enemy.type === "warden") ??
        null;

      if (
        !roomChanged &&
        this.wardenPrevId !== null &&
        this.wardenPrevPending === "slam" &&
        this.wardenPrevWindup > 0 &&
        activeWarden &&
        activeWarden.id === this.wardenPrevId &&
        (activeWarden.attackWindup <= 0 || activeWarden.pendingAttack !== "slam")
      ) {
        this.effects?.spawnWardenSlam(activeWarden.x, activeWarden.y);
      }

      if (activeWarden && activeWarden.hp > 0) {
        this.wardenPrevId = activeWarden.id;
        this.wardenPrevPending = activeWarden.pendingAttack ?? null;
        this.wardenPrevWindup = activeWarden.attackWindup;
      } else {
        this.wardenPrevId = null;
        this.wardenPrevPending = null;
        this.wardenPrevWindup = 0;
      }

      this.updateWardenTelegraph(activeWarden, state.players);
      if (state.door) {
        if (doorGlow) {
          doorGlow.setPosition(state.door.x - 16, state.door.y);
          doorGlow.setFillStyle(
            state.door.open ? 0x2ec97e : 0xc93446,
            state.door.open ? 0.24 : 0.18
          );
        }
        if (doorSprite) {
          doorSprite.setPosition(state.door.x, state.door.y);
          if (doorIsOpen !== state.door.open) {
            doorIsOpen = state.door.open;
            doorSprite.setTexture(
              state.door.open ? "env-door-open" : "env-door-locked"
            );
          }
        }
      }

      this.effects?.setVictoryActive(Boolean(state.runComplete || state.victory));

      updateGameUi(state, socket.id);
    });

      socket.on(
        "enemyHealed",
        (data: { enemyId: string; healerId: string }) => {
          const healedSprite = enemySprites.get(data.enemyId);
          const healerSprite = enemySprites.get(data.healerId);

          if (healedSprite) {
            healedSprite.setData("healFlashUntil", this.time.now + 150);
            this.setEnemyFlash(healedSprite, 0x8dffbf);
            this.effects?.spawnHealPulse(healedSprite.x, healedSprite.y);
          }

          if (healerSprite) {
            healerSprite.setData("healFlashUntil", this.time.now + 150);
            this.setEnemyFlash(healerSprite, 0x8dffbf);
          }
        }
      );
  }

  update(time: number, delta: number) {
    this.effects?.update(delta);
    this.roomDecor?.update(time);

    if (socket.id && this.lastState?.players[socket.id]) {
      const localPlayer = this.lastState.players[socket.id];
      const localBg = playerHealthBarBgs.get(socket.id);
      const localBar = playerHealthBars.get(socket.id);
      if (localBg && localBar) {
        const localMaxHp = Math.max(1, localPlayer.maxHp || 100);
        const localRatio = localPlayer.hp / localMaxHp;
        if (localPlayer.hp > 0 && localRatio <= 0.3) {
          const pulse = 0.5 + 0.5 * Math.sin(time * 0.009);
          localBar.setAlpha(0.72 + pulse * 0.28).setScale(1, 1 + pulse * 0.22);
          localBg.setAlpha(0.76 + pulse * 0.2);
        } else {
          const isLocalDead = localPlayer.hp <= 0;
          localBar.setAlpha(isLocalDead ? 0.45 : 1).setScale(1, 1);
          localBg.setAlpha(isLocalDead ? 0.5 : 0.86);
        }
      }
    }

    if (this.isPointerAttackHeld) {
      if (!this.input.activePointer.leftButtonDown()) {
        this.isPointerAttackHeld = false;
      } else {
        this.attemptLocalAttack(this.input.activePointer, false);
      }
    }
    const dx = (this.keys.D.isDown ? 1 : 0) - (this.keys.A.isDown ? 1 : 0);
    const dy = (this.keys.S.isDown ? 1 : 0) - (this.keys.W.isDown ? 1 : 0);

    socket.emit("input", { dx, dy });

    if (Phaser.Input.Keyboard.JustDown(this.keys.SHIFT)) {
      socket.emit("dash", { dx, dy });
    }

    if (
      Phaser.Input.Keyboard.JustDown(this.keys.R) &&
      this.lastState?.runComplete
    ) {
      socket.emit("restartRun");
    }
  }

  private attemptLocalAttack(
    pointer: Phaser.Input.Pointer,
    emitEvenIfOnCooldown: boolean
  ) {
    const localPlayer = this.getLocalPlayer();

    if (!localPlayer || localPlayer.hp <= 0 || this.lastState?.runComplete) {
      return;
    }

    const serverCd = localPlayer.attackCooldown ?? 0;
    const canPredictAttack =
      serverCd <= 0 && this.time.now >= this.localAttackCooldownUntil;

    if (!emitEvenIfOnCooldown && !canPredictAttack) {
      return;
    }

    const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
    const angle = Phaser.Math.Angle.Between(
      localPlayer.x,
      localPlayer.y,
      worldPoint.x,
      worldPoint.y
    );
    this.localLastClickAngle = angle;

    const localId = socket.id ?? "";
    const localSprite = playerSprites.get(localId);
    const roleVariant: "vanguard" | "strider" =
      (localPlayer.slot ?? 0) % 2 === 0 ? "vanguard" : "strider";

    if (canPredictAttack) {
      this.effects?.spawnSlash(localPlayer.x, localPlayer.y, angle, roleVariant);

      if (localSprite) {
        localSprite.setData(
          "facing",
          getFacingFromVector(Math.cos(angle), Math.sin(angle), "down")
        );
        localSprite.setData("attackPoseUntil", this.time.now + 180);
      }

      this.localAttackCooldownUntil =
        this.time.now + PLAYER_ATTACK_COOLDOWN_MS;
      this.localPredictedSlashUntil = this.time.now + 120;
    }

    socket.emit("attack", { angle });
  }

  private getLocalPlayer(): PlayerState | null {
    if (!this.lastState) {
      return null;
    }

    const playerId = socket.id ?? "";

    return this.lastState.players[playerId] ?? null;
  }

  private getEnemyColors(type: string): { fill: number; stroke: number } {
    if (type === "chaser") return { fill: 0xb82538, stroke: 0xf04b5a };
    if (type === "shooter") return { fill: 0x2b5cd6, stroke: 0x5ea6ff };
    if (type === "support") return { fill: 0x249c5e, stroke: 0x57e08d };
    if (type === "warden") return { fill: 0x35304d, stroke: 0x9d4edd };
    return { fill: 0x4c5b75, stroke: 0x93a0b8 };
  }

  private setEnemyFlash(
    obj: Phaser.GameObjects.Sprite | Phaser.GameObjects.Rectangle,
    flashColor: number | null,
    fallbackFill?: number
  ) {
    if (obj instanceof Phaser.GameObjects.Sprite) {
      if (flashColor !== null) {
        obj.setTint(flashColor).setTintMode(Phaser.TintModes.FILL);
      } else {
        obj.setTintMode(Phaser.TintModes.MULTIPLY).clearTint();
      }
      return;
    }

    obj.setFillStyle(flashColor ?? fallbackFill ?? 0x4c5b75);
  }

  private updatePlayers(players: Record<string, PlayerState>) {
    for (const [id, player] of Object.entries(players)) {
      const slotIndex = player.slot ?? 0;
      const role: PlayerRoleKey =
        slotIndex % 2 === 0 ? "player-vanguard" : "player-strider";
      let sprite = playerSprites.get(id);

      if (!sprite) {
        sprite = this.add
          .sprite(player.x, player.y, role, 0)
          .setOrigin(0.5, 0.54)
          .setScale(2)
          .setDepth(10);

        sprite.setData("facing", "down");
        sprite.setData("role", role);
        playerSprites.set(id, sprite);
      } else if (sprite.getData("role") !== role) {
        sprite.setData("role", role);
      }

      const prevFacing = (sprite.getData("facing") as FacingDir) ?? "down";
      const attackPoseUntil = (sprite.getData("attackPoseUntil") as number) ?? 0;
      const isDead = player.hp <= 0;
      const isDashing = !isDead && (player.dashTimer ?? 0) > 0;

      const isLocal = id === socket.id;
      if (isLocal && this.followedPlayerId !== id) {
        this.cameras.main.startFollow(sprite, true, 0.12, 0.12);
        this.followedPlayerId = id;
      }
      const prevAttackCd = playerLastAttackCd.get(id) ?? 0;
      const attackCd = player.attackCooldown ?? 0;
      const attackAccepted = attackCd > prevAttackCd + 0.05;
      playerLastAttackCd.set(id, attackCd);

      if (isLocal && isDead) {
        this.localAttackCooldownUntil = 0;
        this.localPredictedSlashUntil = 0;
        this.localLastClickAngle = null;
      }

      if (!isLocal && attackAccepted && !isDead) {
        sprite.setData("attackPoseUntil", this.time.now + 180);
      }

      const prevHp = playerLastHp.get(id);
      if (prevHp !== undefined && player.hp < prevHp) {
        sprite.setData("hurtFlashUntil", this.time.now + 140);
        this.effects?.spawnHitSpark(player.x, player.y);
      }
      playerLastHp.set(id, player.hp);

      let facing = prevFacing;
      if (
        isDashing &&
        Math.hypot(player.dashDx ?? 0, player.dashDy ?? 0) > 0.05
      ) {
        facing = getFacingFromVector(
          player.dashDx ?? 0,
          player.dashDy ?? 0,
          prevFacing
        );
      } else if (Math.hypot(player.dx ?? 0, player.dy ?? 0) > 0.05) {
        facing = getFacingFromVector(
          player.dx ?? 0,
          player.dy ?? 0,
          prevFacing
        );
      } else if (
        this.time.now >= attackPoseUntil &&
        Math.hypot(player.x - sprite.x, player.y - sprite.y) > 0.5
      ) {
        facing = getFacingFromVector(
          player.x - sprite.x,
          player.y - sprite.y,
          prevFacing
        );
      }

      if (isLocal && attackAccepted && !isDead) {
        const alreadyPredicted = this.time.now < this.localPredictedSlashUntil;
        this.localPredictedSlashUntil = 0;
        this.localAttackCooldownUntil =
          this.time.now +
          Math.min(PLAYER_ATTACK_COOLDOWN_MS, Math.max(0, attackCd * 1000));

        if (!alreadyPredicted) {
          const backupAngle = this.localLastClickAngle ?? DIR_ANGLE[facing];
          facing = getFacingFromVector(
            Math.cos(backupAngle),
            Math.sin(backupAngle),
            facing
          );
          sprite.setData("attackPoseUntil", this.time.now + 180);
          this.effects?.spawnSlash(
            player.x,
            player.y,
            backupAngle,
            role === "player-vanguard" ? "vanguard" : "strider"
          );
        }
      } else if (
        isLocal &&
        !isDead &&
        attackCd <= 0 &&
        this.time.now >= this.localPredictedSlashUntil
      ) {
        this.localAttackCooldownUntil = 0;
      }

      sprite.setData("facing", facing);

      if (!isLocal && attackAccepted && !isDead) {
        this.effects?.spawnSlash(
          player.x,
          player.y,
          DIR_ANGLE[facing],
          role === "player-vanguard" ? "vanguard" : "strider"
        );
      }

      const nextAttackPoseUntil =
        (sprite.getData("attackPoseUntil") as number) ?? 0;
      const isAttacking =
        !isDead && !isDashing && this.time.now < nextAttackPoseUntil;
      const isMoving =
        !isDead &&
        (Math.hypot(player.dx ?? 0, player.dy ?? 0) > 0.05 ||
          Math.hypot(player.x - sprite.x, player.y - sprite.y) > 0.5);

      const rowStart = DIR_ROW[facing] * 8;

      if (isDashing) {
        const lastTrailAt = (sprite.getData("lastDashTrailAt") as number) ?? 0;
        if (this.time.now - lastTrailAt >= 45) {
          sprite.setData("lastDashTrailAt", this.time.now);
          this.effects?.spawnDashAfterimage(
            sprite.x,
            sprite.y,
            role,
            rowStart + 6,
            role === "player-vanguard" ? 0xf5c85b : 0x66e0ff
          );
        }
      }

      if (isDead) {
        sprite.anims.stop();
        sprite.setTexture(role, rowStart + 7);
        sprite.setAlpha(0.75);
      } else if (isDashing) {
        sprite.anims.stop();
        sprite.setTexture(role, rowStart + 6);
        sprite.setAlpha(0.92);
      } else if (isAttacking) {
        sprite.anims.stop();
        sprite.setTexture(role, rowStart + 5);
        sprite.setAlpha(1);
      } else if (isMoving) {
        sprite.setAlpha(1);
        sprite.play(`${role}-walk-${facing}`, true);
      } else {
        sprite.setAlpha(1);
        sprite.play(`${role}-idle-${facing}`, true);
      }

      const hurtFlashUntil = (sprite.getData("hurtFlashUntil") as number) ?? 0;
      if (!isDead && this.time.now < hurtFlashUntil) {
        sprite.setTint(0xff6b7a).setTintMode(Phaser.TintModes.FILL);
      } else {
        sprite.setTintMode(Phaser.TintModes.MULTIPLY).clearTint();
      }

      sprite.setPosition(player.x, player.y);

      let shadow = playerShadows.get(id);
      if (!shadow) {
        shadow = this.add
          .ellipse(player.x, player.y + 13, 26, 10, 0x0c0e17, 0.38)
          .setDepth(9);
        playerShadows.set(id, shadow);
      }
      shadow.setPosition(player.x, player.y + 13);
      shadow.setAlpha(isDead ? 0.2 : 0.38);

      if (id === socket.id && localPlayerRing) {
        localPlayerRing
          .setPosition(player.x, player.y + 13)
          .setStrokeStyle(
            1.5,
            role === "player-vanguard" ? 0xf5c85b : 0x66e0ff,
            isDead ? 0.25 : 0.55
          )
          .setVisible(true);
      }

      const barWidth = 28;
      const barHeight = 3;
      const barOffsetY = 26;
      const maxHp = Math.max(1, player.maxHp || 100);
      const hpRatio = Math.max(0, Math.min(1, player.hp / maxHp));
      const barColor = getOverheadHpColor(hpRatio);

      let healthBarBg = playerHealthBarBgs.get(id);
      if (!healthBarBg) {
        healthBarBg = this.add
          .rectangle(
            player.x,
            player.y - barOffsetY,
            barWidth + 2,
            barHeight + 2,
            0x0c0e17,
            0.86
          )
          .setDepth(10.9);
        playerHealthBarBgs.set(id, healthBarBg);
      }
      healthBarBg.setPosition(player.x, player.y - barOffsetY);
      healthBarBg.setSize(barWidth + 2, barHeight + 2);
      healthBarBg.setAlpha(isDead ? 0.5 : 0.86);

      let healthBar = playerHealthBars.get(id);
      if (!healthBar) {
        healthBar = this.add
          .rectangle(
            player.x - barWidth / 2,
            player.y - barOffsetY,
            barWidth,
            barHeight,
            barColor
          )
          .setOrigin(0, 0.5)
          .setDepth(11);
        playerHealthBars.set(id, healthBar);
      }

      healthBar.setPosition(player.x - barWidth / 2, player.y - barOffsetY);
      healthBar.setFillStyle(barColor);
      healthBar.width = Math.max(0, barWidth * hpRatio);
      if (isDead) {
        healthBar.setAlpha(0.45).setScale(1, 1);
      } else if (id !== socket.id || hpRatio > 0.3) {
        healthBar.setAlpha(1).setScale(1, 1);
      }
    }

    if (localPlayerRing && (!socket.id || !players[socket.id])) {
      localPlayerRing.setVisible(false);
    }

    for (const [id, sprite] of playerSprites) {
      if (!players[id]) {
        if (this.followedPlayerId === id) {
          this.cameras.main.stopFollow();
          this.followedPlayerId = null;
        }
        sprite.destroy();
        playerSprites.delete(id);

        const shadow = playerShadows.get(id);
        if (shadow) {
          shadow.destroy();
          playerShadows.delete(id);
        }

        const healthBarBg = playerHealthBarBgs.get(id);
        if (healthBarBg) {
          healthBarBg.destroy();
          playerHealthBarBgs.delete(id);
        }

        const healthBar = playerHealthBars.get(id);
        if (healthBar) {
          healthBar.destroy();
          playerHealthBars.delete(id);
        }

        playerLastHp.delete(id);
        playerLastAttackCd.delete(id);
      }
    }
  }

  private getNearestLivingPlayer(
    x: number,
    y: number,
    players: Record<string, PlayerState>
  ): PlayerState | null {
    let nearest: PlayerState | null = null;
    let nearestDist = Number.MAX_SAFE_INTEGER;
    for (const player of Object.values(players)) {
      if (player.hp <= 0) continue;
      const dist = Math.hypot(player.x - x, player.y - y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = player;
      }
    }
    return nearest;
  }

  private updateWardenTelegraph(
    warden: EnemyState | null,
    players: Record<string, PlayerState>
  ) {
    const gfx = this.wardenTelegraphGfx;
    if (!gfx) return;
    gfx.clear();

    if (!warden || warden.hp <= 0 || warden.attackWindup <= 0 || !warden.pendingAttack) {
      return;
    }

    if (warden.pendingAttack === "slam") {
      const progress = Phaser.Math.Clamp(
        1 - warden.attackWindup / WARDEN_SLAM_WINDUP,
        0,
        1
      );
      const innerRadius = 14 + (WARDEN_SLAM_RANGE - 14) * progress;

      gfx.fillStyle(0xff5e7e, 0.14 + 0.18 * progress);
      gfx.fillCircle(warden.x, warden.y, innerRadius);

      gfx.lineStyle(2, 0xffbe55, 0.9);
      gfx.strokeCircle(warden.x, warden.y, innerRadius);

      gfx.lineStyle(2, 0xff5e7e, 0.9);
      gfx.strokeCircle(warden.x, warden.y, WARDEN_SLAM_RANGE);

      for (const [tx, ty] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const sx = warden.x + tx * (WARDEN_SLAM_RANGE - 6);
        const sy = warden.y + ty * (WARDEN_SLAM_RANGE - 6);
        const ex = warden.x + tx * (WARDEN_SLAM_RANGE + 3);
        const ey = warden.y + ty * (WARDEN_SLAM_RANGE + 3);
        gfx.lineBetween(sx, sy, ex, ey);
      }
      return;
    }

    if (warden.pendingAttack === "projectile") {
      const progress = Phaser.Math.Clamp(
        1 - warden.attackWindup / WARDEN_PROJECTILE_WINDUP,
        0,
        1
      );
      const sigilR = 38 - 10 * progress;

      gfx.lineStyle(2, 0xc77dff, 0.65 + 0.3 * progress);
      gfx.strokeCircle(warden.x, warden.y, sigilR);
      this.strokeDiamond(gfx, warden.x, warden.y, sigilR);

      const target = this.getNearestLivingPlayer(warden.x, warden.y, players);
      if (target) {
        gfx.lineStyle(6, 0x9d4edd, 0.2 + 0.25 * progress);
        gfx.lineBetween(warden.x, warden.y, target.x, target.y);

        gfx.lineStyle(2, 0xe5b8ff, 0.6 + 0.35 * progress);
        gfx.lineBetween(warden.x, warden.y, target.x, target.y);

        const markR = 12 - 4 * progress;
        gfx.lineStyle(2, 0xf2e0ff, 0.75 + 0.2 * progress);
        this.strokeDiamond(gfx, target.x, target.y, markR);
      }
    }
  }

  private strokeDiamond(
    gfx: Phaser.GameObjects.Graphics,
    cx: number,
    cy: number,
    radius: number
  ) {
    gfx.lineBetween(cx, cy - radius, cx + radius, cy);
    gfx.lineBetween(cx + radius, cy, cx, cy + radius);
    gfx.lineBetween(cx, cy + radius, cx - radius, cy);
    gfx.lineBetween(cx - radius, cy, cx, cy - radius);
  }

  private updateEnemies(
    enemies: Record<string, EnemyState>,
    players: Record<string, PlayerState> = {},
    roomChanged = false
  ) {
    for (const [id, enemy] of Object.entries(enemies)) {
      const spriteKey = ENEMY_SPRITE_KEYS[enemy.type];
      const { fill, stroke } = this.getEnemyColors(enemy.type);
      const isWarden = enemy.type === "warden";
      let sprite = enemySprites.get(id);

      if (sprite && sprite.getData("enemyType") !== enemy.type) {
        sprite.destroy();
        sprite = undefined;
        enemySprites.delete(id);
      }

      if (!sprite) {
        if (spriteKey) {
          sprite = this.add
            .sprite(enemy.x, enemy.y, spriteKey, 0)
            .setOrigin(0.5, 0.54)
            .setScale(2)
            .setDepth(isWarden ? 5.5 : 5);
        } else {
          const size = isWarden ? 48 : 28;
          const strokeWidth = isWarden ? 3 : 2;
          sprite = this.add
            .rectangle(enemy.x, enemy.y, size, size, fill)
            .setStrokeStyle(strokeWidth, stroke)
            .setDepth(5);
        }

        sprite.setData("enemyType", enemy.type);
        enemySprites.set(id, sprite);
      }

      const dx = enemy.x - sprite.x;
      const dy = enemy.y - sprite.y;
      sprite.setPosition(enemy.x, enemy.y);

      const lastHp = enemyLastHp.get(id);
      if (!roomChanged && lastHp !== undefined && enemy.hp < lastHp) {
        sprite.setData("hitFlashUntil", this.time.now + 120);
        this.effects?.spawnHitSpark(enemy.x, enemy.y);
      }
      enemyLastHp.set(id, enemy.hp);

      const healFlashUntil = (sprite.getData("healFlashUntil") as number) ?? 0;
      const hitFlashUntil = (sprite.getData("hitFlashUntil") as number) ?? 0;

      if (sprite instanceof Phaser.GameObjects.Sprite && spriteKey) {
        if (Math.abs(dx) > 0.35) {
          sprite.setFlipX(dx < 0);
        } else if (
          isWarden &&
          enemy.attackWindup > 0 &&
          enemy.pendingAttack === "projectile"
        ) {
          const target = this.getNearestLivingPlayer(enemy.x, enemy.y, players);
          if (target && Math.abs(target.x - enemy.x) > 4) {
            sprite.setFlipX(target.x < enemy.x);
          }
        }

        if (isWarden) {
          if (this.time.now < hitFlashUntil) {
            sprite.anims.stop();
            sprite.setFrame(5);
          } else if (enemy.attackWindup > 0 && enemy.pendingAttack === "slam") {
            sprite.anims.stop();
            sprite.setFrame(3);
          } else if (
            enemy.attackWindup > 0 &&
            enemy.pendingAttack === "projectile"
          ) {
            sprite.anims.stop();
            sprite.setFrame(4);
          } else if (Math.hypot(dx, dy) > 0.35) {
            sprite.play(`${spriteKey}-move`, true);
          } else {
            sprite.play(`${spriteKey}-idle`, true);
          }
        } else {
          if (enemy.attackWindup > 0) {
            sprite.anims.stop();
            sprite.setFrame(3);
          } else if (Math.hypot(dx, dy) > 0.35) {
            sprite.play(`${spriteKey}-move`, true);
          } else {
            sprite.play(`${spriteKey}-idle`, true);
          }
        }

        if (this.time.now < healFlashUntil) {
          this.setEnemyFlash(sprite, 0x8dffbf);
        } else if (this.time.now < hitFlashUntil) {
          this.setEnemyFlash(sprite, 0xffffff);
        } else {
          this.setEnemyFlash(sprite, null);
        }
      } else {
        if (this.time.now < healFlashUntil) {
          this.setEnemyFlash(sprite, 0x8dffbf, fill);
        } else if (this.time.now < hitFlashUntil) {
          this.setEnemyFlash(sprite, 0xffffff, fill);
        } else if (enemy.attackWindup > 0) {
          this.setEnemyFlash(sprite, 0xffbe55, fill);
        } else {
          this.setEnemyFlash(sprite, null, fill);
        }
      }

      const shadowWidth = isWarden
        ? 58
        : enemy.type === "shooter"
          ? 22
          : 28;
      const shadowHeight = isWarden
        ? 18
        : enemy.type === "shooter"
          ? 8
          : 10;
      const shadowOffsetY = isWarden
        ? 30
        : enemy.type === "shooter"
          ? 15
          : 14;
      const shadowAlpha = isWarden
        ? 0.45
        : enemy.type === "shooter"
          ? 0.3
          : 0.38;

      let shadow = enemyShadows.get(id);
      if (!shadow) {
        shadow = this.add
          .ellipse(
            enemy.x,
            enemy.y + shadowOffsetY,
            shadowWidth,
            shadowHeight,
            0x0c0e17,
            shadowAlpha
          )
          .setDepth(4);
        enemyShadows.set(id, shadow);
      }
      shadow.setPosition(enemy.x, enemy.y + shadowOffsetY);
      shadow.setSize(shadowWidth, shadowHeight);
      shadow.setAlpha(shadowAlpha);

      if (isWarden) {
        const oldBg = enemyHealthBarBgs.get(id);
        if (oldBg) {
          oldBg.destroy();
          enemyHealthBarBgs.delete(id);
        }
        const oldBar = enemyHealthBars.get(id);
        if (oldBar) {
          oldBar.destroy();
          enemyHealthBars.delete(id);
        }
        continue;
      }

      const barWidth = 28;
      const barHeight = 3;
      const barOffsetY = 26;
      const hpRatio =
        enemy.maxHp > 0 ? Math.max(0, Math.min(1, enemy.hp / enemy.maxHp)) : 0;
      const barColor = getOverheadHpColor(hpRatio);

      let healthBarBg = enemyHealthBarBgs.get(id);
      if (!healthBarBg) {
        healthBarBg = this.add
          .rectangle(
            enemy.x,
            enemy.y - barOffsetY,
            barWidth + 2,
            barHeight + 2,
            0x0c0e17,
            0.86
          )
          .setDepth(5.9);
        enemyHealthBarBgs.set(id, healthBarBg);
      }
      healthBarBg.setPosition(enemy.x, enemy.y - barOffsetY);
      healthBarBg.setSize(barWidth + 2, barHeight + 2);

      let healthBar = enemyHealthBars.get(id);
      if (!healthBar) {
        healthBar = this.add
          .rectangle(
            enemy.x - barWidth / 2,
            enemy.y - barOffsetY,
            barWidth,
            barHeight,
            barColor
          )
          .setOrigin(0, 0.5)
          .setDepth(6);
        enemyHealthBars.set(id, healthBar);
      }
      healthBar.setPosition(enemy.x - barWidth / 2, enemy.y - barOffsetY);
      healthBar.setFillStyle(barColor);
      healthBar.width = Math.max(0, barWidth * hpRatio);
    }

    for (const [id, sprite] of enemySprites) {
      if (!enemies[id]) {
        const goneType = String(sprite.getData("enemyType") ?? "unknown");
        if (!roomChanged) {
          this.effects?.spawnDeathPuff(sprite.x, sprite.y, goneType);
        }
        sprite.destroy();
        enemySprites.delete(id);

        const shadow = enemyShadows.get(id);
        if (shadow) {
          shadow.destroy();
          enemyShadows.delete(id);
        }

        const healthBarBg = enemyHealthBarBgs.get(id);
        if (healthBarBg) {
          healthBarBg.destroy();
          enemyHealthBarBgs.delete(id);
        }

        const healthBar = enemyHealthBars.get(id);
        if (healthBar) {
          healthBar.destroy();
          enemyHealthBars.delete(id);
        }

        enemyLastHp.delete(id);
      }
    }
  }
}

export const start = () => {
  const gameContainer = document.getElementById("game");
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: "game",
    backgroundColor: "#10131f",
    pixelArt: true,
    antialias: false,
    roundPixels: true,
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.NO_CENTER,
      width: gameContainer?.clientWidth || window.innerWidth,
      height: gameContainer?.clientHeight || window.innerHeight,
    },
    scene: Main,
  });

  if (gameContainer && typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      game.scale.refresh();
    });
    observer.observe(gameContainer);
  }

  return game;
};