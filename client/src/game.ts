import Phaser from "phaser";
import { io } from "socket.io-client";

const socket = io("http://localhost:3001");

type PlayerState = {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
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

type EnemyState = {
  id: string;
  type: EnemyType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attackWindup: number;
};

type ProjectileState = {
  id: string;
  x: number;
  y: number;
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

function formatRoomName(room: number | "boss" | undefined): string {
  if (room === "boss") return "Boss Room";
  return `Room ${room ?? 1}`;
}

function appendDmRow(parent: HTMLElement, label: string, value: string) {
  const row = document.createElement("div");
  row.className = "dm-row";

  const labelEl = document.createElement("div");
  labelEl.className = "dm-label";
  labelEl.textContent = label;

  const valueEl = document.createElement("div");
  valueEl.className = "dm-value";
  valueEl.textContent = value;

  row.append(labelEl, valueEl);
  parent.appendChild(row);
}

let lastDmRenderKey = "";

function createDmSection(parent: HTMLElement, heading: string): HTMLElement {
  const section = document.createElement("div");
  section.className = "dm-section";

  const titleEl = document.createElement("div");
  titleEl.className = "dm-section-title";
  titleEl.textContent = heading;

  section.appendChild(titleEl);
  parent.appendChild(section);
  return section;
}

function updateDmPanel(state: GameState) {
  const panel = document.getElementById("dm-panel");
  if (!panel) return;

  const memory = state.partyMemory ?? {
    meleeHits: 0,
    deaths: 0,
    damageTaken: 0,
    supportKills: 0,
  };
  const roomName = formatRoomName(state.currentRoom);
  const dm = state.dm;
  const decisionSource = dm
    ? dm.source === "ai"
      ? "AI"
      : `Fallback (${dm.fallbackReason ?? "deterministic"})`
    : "Waiting for server state...";

  const renderKey = [
    roomName,
    memory.meleeHits,
    memory.deaths,
    memory.damageTaken,
    memory.supportKills,
    dm?.eventId ?? "",
    dm?.eventDescription ?? "",
    dm?.narration ?? "",
    decisionSource,
  ].join("|");

  if (renderKey === lastDmRenderKey) return;
  lastDmRenderKey = renderKey;

  panel.replaceChildren();

  const title = document.createElement("div");
  title.className = "dm-title";
  title.textContent = "Dungeon Master";
  panel.appendChild(title);

  const liveSection = createDmSection(panel, "Live Party Observation");
  appendDmRow(liveSection, "Current Room", roomName);
  appendDmRow(liveSection, "Melee Hits", String(memory.meleeHits));
  appendDmRow(liveSection, "Deaths", String(memory.deaths));
  appendDmRow(liveSection, "Total Damage Taken", String(memory.damageTaken));
  appendDmRow(
    liveSection,
    "Support Enemies Defeated",
    String(memory.supportKills)
  );

  const decisionSection = createDmSection(panel, "Current Room Decision");
  if (!dm) {
    appendDmRow(decisionSection, "Status", decisionSource);
    return;
  }

  appendDmRow(
    decisionSection,
    "Selected Event",
    `${dm.eventId}\n${dm.eventDescription}`
  );
  appendDmRow(decisionSection, "Warden Narration", dm.narration);
  appendDmRow(decisionSection, "Decision Source", decisionSource);
}

const playerSprites = new Map<string, Phaser.GameObjects.Rectangle>();
const playerHealthBars = new Map<string, Phaser.GameObjects.Rectangle>();

const enemySprites = new Map<string, Phaser.GameObjects.Rectangle>();
const enemyHealthBars = new Map<string, Phaser.GameObjects.Rectangle>();
const enemyLastHp = new Map<string, number>();

const projectileSprites = new Map<string, Phaser.GameObjects.Rectangle>();
let doorSprite: Phaser.GameObjects.Rectangle | null = null;

class Main extends Phaser.Scene {
  keys!: Record<string, Phaser.Input.Keyboard.Key>;
  lastState: GameState | null = null;
  victoryText: Phaser.GameObjects.Text | null = null;
  wardenBannerText: Phaser.GameObjects.Text | null = null;

  create() {
    this.keys = this.input.keyboard!.addKeys(
      "W,A,S,D,SHIFT,R"
    ) as Record<string, Phaser.Input.Keyboard.Key>;

    this.add.rectangle(400, 300, 800, 600, 0x222233).setDepth(0);

    this.add.rectangle(400, 10, 800, 20, 0x444455).setDepth(20);
    this.add.rectangle(400, 590, 800, 20, 0x444455).setDepth(20);
    this.add.rectangle(10, 300, 20, 600, 0x444455).setDepth(20);
    this.add.rectangle(790, 300, 20, 600, 0x444455).setDepth(20);

    doorSprite = this.add.rectangle(
      765,
      300,
      30,
      80,
      0x884444
    );

    doorSprite.setDepth(19);

    this.victoryText = this.add
      .text(400, 260, "VICTORY — The Warden has been defeated.", {
        fontSize: "20px",
        color: "#44ff88",
        align: "center",
        backgroundColor: "#11111a",
        padding: { x: 18, y: 12 },
        wordWrap: { width: 660 },
      })
      .setOrigin(0.5)
      .setDepth(30)
      .setVisible(false);

    this.wardenBannerText = this.add
      .text(400, 28, "", {
        fontSize: "13px",
        color: "#e6d8ff",
        align: "center",
        backgroundColor: "#11111acc",
        padding: { x: 10, y: 6 },
        wordWrap: { width: 740 },
      })
      .setOrigin(0.5, 0)
      .setDepth(25)
      .setVisible(false);

    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (!pointer.leftButtonDown()) {
        return;
      }

      const localPlayer = this.getLocalPlayer();

      if (!localPlayer || localPlayer.hp <= 0) {
        return;
      }

      const angle = Phaser.Math.Angle.Between(
        localPlayer.x,
        localPlayer.y,
        pointer.worldX,
        pointer.worldY
      );

      const attackX = localPlayer.x + Math.cos(angle) * 45;
      const attackY = localPlayer.y + Math.sin(angle) * 45;

      const attackEffect = this.add.rectangle(
        attackX,
        attackY,
        35,
        35,
        0xffffff,
        0.6
      );

      attackEffect.setDepth(15);

      this.tweens.add({
        targets: attackEffect,
        scale: 0.2,
        alpha: 0,
        duration: 150,
        onComplete: () => {
          attackEffect.destroy();
        },
      });

      socket.emit("attack", { angle });
    });

    socket.on("state", (state: GameState) => {
      this.lastState = state;

      this.updatePlayers(state.players);
      this.updateEnemies(state.enemies);
      this.updateProjectiles(state.projectiles ?? {});
      if (state.door && doorSprite) {
        doorSprite.setPosition(state.door.x, state.door.y);
        doorSprite.setSize(state.door.width, state.door.height);

        doorSprite.setFillStyle(state.door.open ? 0x44ff88 : 0x884444);
      }

      if (state.runComplete || state.victory) {
        const adaptationLabel = state.selectedAdaptation ?? "watchful-silence";
        const lines = [
          "VICTORY — The Warden has been defeated.",
          `Next Run Adaptation: ${adaptationLabel}`,
        ];

        if (state.wardenNarration) {
          lines.push(`"${state.wardenNarration}"`);
        }

        if (state.partyMemory) {
          const m = state.partyMemory;
          lines.push(
            `Memory — Melee Hits: ${m.meleeHits} | Deaths: ${m.deaths} | Damage: ${m.damageTaken} | Supports: ${m.supportKills}`
          );
        }

        lines.push("Press R to start the next run");

        this.victoryText?.setText(lines.join("\n\n"));
        this.victoryText?.setVisible(true);
        this.wardenBannerText?.setVisible(false);
      } else {
        this.victoryText?.setVisible(false);

        if (state.activeAdaptation && state.wardenNarration) {
          this.wardenBannerText?.setText(
            `[${state.activeAdaptation}] ${state.wardenNarration}`
          );
          this.wardenBannerText?.setVisible(true);
        } else {
          this.wardenBannerText?.setVisible(false);
        }
      }

      updateDmPanel(state);
    });

      socket.on(

        "enemyHealed",
        (data: { enemyId: string; healerId: string }) => {
          const healedSprite = enemySprites.get(data.enemyId);
          const healerSprite = enemySprites.get(data.healerId);

          if (healedSprite) {
            healedSprite.setData("healFlashUntil", this.time.now + 150);
            healedSprite.setFillStyle(0xffffff);
          }

          if (healerSprite) {
            healerSprite.setData("healFlashUntil", this.time.now + 150);
            healerSprite.setFillStyle(0xffffff);
          }
        }
      );
  }

  update() {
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

  private getLocalPlayer(): PlayerState | null {
    if (!this.lastState) {
      return null;
    }

    const playerId = socket.id ?? "";

    return this.lastState.players[playerId] ?? null;
  }

  private updatePlayers(players: Record<string, PlayerState>) {
    for (const [id, player] of Object.entries(players)) {
      let sprite = playerSprites.get(id);

      if (!sprite) {
        sprite = this.add.rectangle(
          player.x,
          player.y,
          24,
          24,
          id === socket.id ? 0xffaa33 : 0x66ccff
        );

        sprite.setDepth(10);
        playerSprites.set(id, sprite);
      }

      sprite.setPosition(player.x, player.y);

      let healthBar = playerHealthBars.get(id);

      if (!healthBar) {
        healthBar = this.add.rectangle(
          player.x,
          player.y - 20,
          30,
          5,
          0x44ff88
        );

        healthBar.setDepth(11);
        playerHealthBars.set(id, healthBar);
      }

      healthBar.setPosition(player.x, player.y - 20);
      healthBar.width = 30 * (player.hp / player.maxHp);
    }

    for (const [id, sprite] of playerSprites) {
      if (!players[id]) {
        sprite.destroy();
        playerSprites.delete(id);

        const healthBar = playerHealthBars.get(id);

        if (healthBar) {
          healthBar.destroy();
          playerHealthBars.delete(id);
        }
      }
    }
  }

  private getEnemyColor(type: EnemyType): number {
    if (type === "shooter") return 0x55aaff;
    if (type === "support") return 0x44ff88;
    if (type === "warden") return 0xaa44ff;
    return 0xff5555;
  }

  private updateEnemies(enemies: Record<string, EnemyState>) {
  for (const [id, enemy] of Object.entries(enemies)) {
    let sprite = enemySprites.get(id);

    if (!sprite) {
      const color = this.getEnemyColor(enemy.type);
      const size = enemy.type === "warden" ? 48 : 28;

      sprite = this.add.rectangle(enemy.x, enemy.y, size, size, color);
      sprite.setDepth(5);

      enemySprites.set(id, sprite);
    }

    sprite.setPosition(enemy.x, enemy.y);

    const healFlashUntil = sprite.getData("healFlashUntil") ?? 0;

    if (this.time.now >= healFlashUntil) {
      if (enemy.attackWindup > 0) {
        sprite.setFillStyle(0xffaa00);
      } else {
        sprite.setFillStyle(this.getEnemyColor(enemy.type));
      }
}

    const lastHp = enemyLastHp.get(id);

    if (lastHp !== undefined && enemy.hp < lastHp) {
      sprite.setFillStyle(0xffffff);

      sprite.setData("hitFlashUntil", this.time.now + 120);
    }

    enemyLastHp.set(id, enemy.hp);

    const hitFlashUntil = sprite.getData("hitFlashUntil") ?? 0;

    if (
      this.time.now < hitFlashUntil &&
      this.time.now >= healFlashUntil
    ) {
      sprite.setFillStyle(0xffffff);
    }

    const barWidth = enemy.type === "warden" ? 64 : 34;
    const barOffsetY = enemy.type === "warden" ? 34 : 22;

    let healthBar = enemyHealthBars.get(id);

    if (!healthBar) {
      healthBar = this.add.rectangle(
        enemy.x,
        enemy.y - barOffsetY,
        barWidth,
        5,
        0xffaa00
      );

      healthBar.setDepth(6);
      enemyHealthBars.set(id, healthBar);
    }

    healthBar.setPosition(enemy.x, enemy.y - barOffsetY);
    healthBar.width = barWidth * (enemy.hp / enemy.maxHp);
  }

  for (const [id, sprite] of enemySprites) {
    if (!enemies[id]) {
      sprite.destroy();
      enemySprites.delete(id);

      const healthBar = enemyHealthBars.get(id);

      if (healthBar) {
        healthBar.destroy();
        enemyHealthBars.delete(id);
      }

      enemyLastHp.delete(id);
    }
  }
}
  private updateProjectiles(
    projectiles: Record<string, ProjectileState>
  ) {
    for (const [id, projectile] of Object.entries(projectiles)) {
      let sprite = projectileSprites.get(id);

      if (!sprite) {
        sprite = this.add.rectangle(
          projectile.x,
          projectile.y,
          12,
          12,
          0xffee55
        );

        sprite.setDepth(8);
        projectileSprites.set(id, sprite);
      }

      sprite.setPosition(projectile.x, projectile.y);
    }

    for (const [id, sprite] of projectileSprites) {
      if (!projectiles[id]) {
        sprite.destroy();
        projectileSprites.delete(id);
      }
    }
  }
}

export const start = () =>
  new Phaser.Game({
    type: Phaser.AUTO,
    parent: "game",
    backgroundColor: "#16161d",
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: 800,
      height: 600,
    },
    scene: Main,
  });