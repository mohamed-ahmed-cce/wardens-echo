import Phaser from "phaser";

export type ProjectileEffectState = {
  id: string;
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  speed?: number;
};

type AfterimageSlot = {
  sprite: Phaser.GameObjects.Sprite;
  remainingMs: number;
  durationMs: number;
  startAlpha: number;
};

const MAX_BURSTS = 24;
const MAX_AFTERIMAGES = 12;
const MAX_PROJECTILES = 32;

const ANIM_SPECS = [
  {
    key: "fx-shooter-bolt-loop",
    texture: "fx-shooter-bolt",
    frames: [0, 1, 2],
    frameRate: 14,
    repeat: -1,
  },
  {
    key: "fx-warden-orb-loop",
    texture: "fx-warden-orb",
    frames: [0, 1, 2],
    frameRate: 12,
    repeat: -1,
  },
  {
    key: "fx-slash-vanguard",
    texture: "fx-slash",
    frames: [0, 1, 2],
    frameRate: 20,
    repeat: 0,
  },
  {
    key: "fx-slash-strider",
    texture: "fx-slash",
    frames: [3, 4, 5],
    frameRate: 20,
    repeat: 0,
  },
  {
    key: "fx-hit-spark-play",
    texture: "fx-hit-spark",
    frames: [0, 1, 2],
    frameRate: 20,
    repeat: 0,
  },
  {
    key: "fx-heal-play",
    texture: "fx-heal",
    frames: [0, 1, 2, 3],
    frameRate: 12,
    repeat: 0,
  },
  {
    key: "fx-warden-slam-play",
    texture: "fx-warden-slam",
    frames: [0, 1, 2, 3],
    frameRate: 14,
    repeat: 0,
  },
  {
    key: "fx-death-puff-play",
    texture: "fx-death-puff",
    frames: [0, 1, 2, 3],
    frameRate: 13,
    repeat: 0,
  },
] as const;

export function preloadEffects(scene: Phaser.Scene): void {
  scene.load.spritesheet(
    "fx-shooter-bolt",
    "/assets/effects/fx-shooter-bolt-sheet.png",
    { frameWidth: 12, frameHeight: 12 }
  );
  scene.load.spritesheet(
    "fx-warden-orb",
    "/assets/effects/fx-warden-orb-sheet.png",
    { frameWidth: 16, frameHeight: 16 }
  );
  scene.load.spritesheet("fx-slash", "/assets/effects/fx-slash-sheet.png", {
    frameWidth: 28,
    frameHeight: 28,
  });
  scene.load.spritesheet(
    "fx-hit-spark",
    "/assets/effects/fx-hit-spark-sheet.png",
    { frameWidth: 16, frameHeight: 16 }
  );
  scene.load.spritesheet("fx-heal", "/assets/effects/fx-heal-sheet.png", {
    frameWidth: 24,
    frameHeight: 24,
  });
  scene.load.spritesheet(
    "fx-warden-slam",
    "/assets/effects/fx-warden-slam-sheet.png",
    { frameWidth: 90, frameHeight: 90 }
  );
  scene.load.spritesheet(
    "fx-death-puff",
    "/assets/effects/fx-death-puff-sheet.png",
    { frameWidth: 24, frameHeight: 24 }
  );
  scene.load.image("fx-victory-burst", "/assets/effects/fx-victory-burst.png");
}

export class EffectsManager {
  private readonly scene: Phaser.Scene;
  private readonly burstPool: Phaser.GameObjects.Sprite[] = [];
  private nextBurstIdx = 0;

  private readonly afterimagePool: AfterimageSlot[] = [];
  private nextAfterimageIdx = 0;

  private readonly freeProjectiles: Phaser.GameObjects.Sprite[] = [];
  private readonly activeProjectiles = new Map<
    string,
    Phaser.GameObjects.Sprite
  >();

  private readonly transitionVeil: Phaser.GameObjects.Rectangle;
  private readonly transitionRune: Phaser.GameObjects.Graphics;
  private transitionRemainingMs = 0;
  private readonly transitionDurationMs = 280;

  private readonly victoryOuterHalo: Phaser.GameObjects.Arc;
  private readonly victoryInnerHalo: Phaser.GameObjects.Arc;
  private readonly victoryBurstSprite: Phaser.GameObjects.Image;
  private victoryActive = false;
  private victoryElapsedMs = 0;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.registerAnimations();

    for (let i = 0; i < MAX_BURSTS; i++) {
      const sprite = scene.add
        .sprite(0, 0, "fx-hit-spark", 0)
        .setScale(2)
        .setActive(false)
        .setVisible(false);

      sprite.on("animationcomplete", () => {
        if (sprite.anims.currentAnim?.repeat === -1) return;
        this.resetPooledSprite(sprite);
      });
      this.burstPool.push(sprite);
    }

    for (let i = 0; i < MAX_AFTERIMAGES; i++) {
      const sprite = scene.add
        .sprite(0, 0, "player-vanguard", 0)
        .setOrigin(0.5, 0.54)
        .setScale(2)
        .setDepth(8.5)
        .setActive(false)
        .setVisible(false);
      this.afterimagePool.push({
        sprite,
        remainingMs: 0,
        durationMs: 180,
        startAlpha: 0.42,
      });
    }

    for (let i = 0; i < MAX_PROJECTILES; i++) {
      const sprite = scene.add
        .sprite(0, 0, "fx-shooter-bolt", 0)
        .setScale(2)
        .setDepth(8)
        .setActive(false)
        .setVisible(false);
      this.freeProjectiles.push(sprite);
    }

    this.transitionVeil = scene.add
      .rectangle(400, 300, 800, 600, 0x0c0e17, 0)
      .setScrollFactor(0)
      .setDepth(27)
      .setVisible(false);

    this.transitionRune = scene.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(27.5)
      .setVisible(false);
    this.transitionRune.lineStyle(2, 0xd59eff, 0.9);
    this.transitionRune.strokeCircle(0, 0, 32);
    this.transitionRune.lineStyle(2, 0xf2e0ff, 0.85);
    this.transitionRune.lineBetween(0, -40, 40, 0);
    this.transitionRune.lineBetween(40, 0, 0, 40);
    this.transitionRune.lineBetween(0, 40, -40, 0);
    this.transitionRune.lineBetween(-40, 0, 0, -40);

    this.victoryOuterHalo = scene.add
      .circle(400, 295, 112, 0x9d4edd, 0.14)
      .setScrollFactor(0)
      .setDepth(28.8)
      .setVisible(false);
    this.victoryInnerHalo = scene.add
      .circle(400, 295, 68, 0xf5c85b, 0.16)
      .setScrollFactor(0)
      .setDepth(28.9)
      .setVisible(false);
    this.victoryBurstSprite = scene.add
      .image(400, 295, "fx-victory-burst")
      .setScale(2)
      .setScrollFactor(0)
      .setDepth(29)
      .setAlpha(0.72)
      .setVisible(false);

    this.setViewportSize(scene.scale.width, scene.scale.height);
  }

  public setViewportSize(width: number, height: number): void {
    const cx = width / 2;
    const cy = height / 2;
    this.transitionVeil.setPosition(cx, cy).setSize(800, 600);
    this.transitionRune.setPosition(cx, cy);
    this.victoryOuterHalo.setPosition(cx, cy);
    this.victoryInnerHalo.setPosition(cx, cy);
    this.victoryBurstSprite.setPosition(cx, cy);
  }

  private registerAnimations(): void {
    for (const spec of ANIM_SPECS) {
      if (this.scene.anims.exists(spec.key)) continue;
      this.scene.anims.create({
        key: spec.key,
        frames: this.scene.anims.generateFrameNumbers(spec.texture, {
          frames: [...spec.frames],
        }),
        frameRate: spec.frameRate,
        repeat: spec.repeat,
      });
    }
  }

  private resetPooledSprite(sprite: Phaser.GameObjects.Sprite): void {
    sprite.anims.stop();
    sprite
      .setActive(false)
      .setVisible(false)
      .setScale(2)
      .setRotation(0)
      .setAlpha(1)
      .setTintMode(Phaser.TintModes.MULTIPLY)
      .clearTint();
  }

  private acquireBurst(): Phaser.GameObjects.Sprite {
    for (const sprite of this.burstPool) {
      if (!sprite.active) return sprite;
    }
    const recycled = this.burstPool[this.nextBurstIdx];
    this.nextBurstIdx = (this.nextBurstIdx + 1) % this.burstPool.length;
    this.resetPooledSprite(recycled);
    return recycled;
  }

  private playBurst(
    x: number,
    y: number,
    animKey: string,
    depth: number,
    options?: { rotation?: number; scale?: number; alpha?: number; tint?: number }
  ): void {
    const sprite = this.acquireBurst();
    this.resetPooledSprite(sprite);
    sprite
      .setPosition(x, y)
      .setOrigin(0.5, 0.5)
      .setDepth(depth)
      .setScale(options?.scale ?? 2)
      .setRotation(options?.rotation ?? 0)
      .setAlpha(options?.alpha ?? 1)
      .setActive(true)
      .setVisible(true);

    if (options?.tint !== undefined) {
      sprite.setTint(options.tint).setTintMode(Phaser.TintModes.MULTIPLY);
    }

    sprite.play(animKey);
  }

  public syncProjectiles(
    projectiles: Record<string, ProjectileEffectState>
  ): void {
    for (const [id, projectile] of Object.entries(projectiles)) {
      const isWardenOrb = (projectile.speed ?? 220) >= 240;
      const animKey = isWardenOrb
        ? "fx-warden-orb-loop"
        : "fx-shooter-bolt-loop";
      const angle = Math.atan2(projectile.dy ?? 0, projectile.dx ?? 1);

      let sprite = this.activeProjectiles.get(id);
      if (!sprite) {
        sprite = this.freeProjectiles.pop();
        if (!sprite) continue;
        sprite
          .setOrigin(0.5, 0.5)
          .setScale(2)
          .setDepth(8)
          .setAlpha(1)
          .setActive(true)
          .setVisible(true)
          .setData("animKey", animKey);
        sprite.play(animKey);
        this.activeProjectiles.set(id, sprite);
      } else if (sprite.getData("animKey") !== animKey) {
        sprite.setData("animKey", animKey);
        sprite.play(animKey);
      }

      sprite.setPosition(projectile.x, projectile.y);
      sprite.setRotation(angle);
    }

    for (const [id, sprite] of this.activeProjectiles) {
      if (!projectiles[id]) {
        this.activeProjectiles.delete(id);
        this.resetPooledSprite(sprite);
        this.freeProjectiles.push(sprite);
      }
    }
  }

  public spawnSlash(
    x: number,
    y: number,
    angle: number,
    variant: "vanguard" | "strider"
  ): void {
    const slashX = x + Math.cos(angle) * 28;
    const slashY = y + Math.sin(angle) * 28;
    const animKey =
      variant === "vanguard" ? "fx-slash-vanguard" : "fx-slash-strider";
    this.playBurst(slashX, slashY, animKey, 15, {
      rotation: angle,
      scale: 2,
      alpha: 0.95,
    });
  }

  public spawnHitSpark(x: number, y: number): void {
    this.playBurst(x, y, "fx-hit-spark-play", 15.5, { scale: 2, alpha: 0.95 });
  }

  public spawnHealPulse(x: number, y: number): void {
    this.playBurst(x, y, "fx-heal-play", 15, { scale: 2, alpha: 0.9 });
  }

  public spawnWardenSlam(x: number, y: number): void {
    this.playBurst(x, y, "fx-warden-slam-play", 14, { scale: 2, alpha: 0.92 });
  }

  public spawnDeathPuff(x: number, y: number, enemyType: string): void {
    const tint =
      enemyType === "chaser"
        ? 0xff99a2
        : enemyType === "shooter"
          ? 0x99d6ff
          : enemyType === "support"
            ? 0x99ffbb
            : enemyType === "warden"
              ? 0xd59eff
              : 0xd8e0ef;
    const scale = enemyType === "warden" ? 3 : 2;
    this.playBurst(x, y, "fx-death-puff-play", 15, {
      scale,
      alpha: 0.9,
      tint,
    });
  }

  public spawnDashAfterimage(
    x: number,
    y: number,
    textureKey: string,
    frame: number,
    color: number
  ): void {
    let slot = this.afterimagePool.find((entry) => entry.remainingMs <= 0);
    if (!slot) {
      slot = this.afterimagePool[this.nextAfterimageIdx];
      this.nextAfterimageIdx =
        (this.nextAfterimageIdx + 1) % this.afterimagePool.length;
    }

    slot.remainingMs = slot.durationMs;
    slot.sprite
      .setTexture(textureKey, frame)
      .setPosition(x, y)
      .setOrigin(0.5, 0.54)
      .setScale(2)
      .setAlpha(slot.startAlpha)
      .setTint(color)
      .setTintMode(Phaser.TintModes.FILL)
      .setActive(true)
      .setVisible(true);
  }

  public triggerRoomTransition(): void {
    this.transitionRemainingMs = this.transitionDurationMs;
    this.transitionVeil.setAlpha(0.72).setVisible(true);
    this.transitionRune.setAlpha(0.85).setScale(1).setVisible(true);
  }

  public setVictoryActive(active: boolean): void {
    if (this.victoryActive === active) return;
    this.victoryActive = active;
    this.victoryElapsedMs = 0;
    this.victoryOuterHalo.setVisible(active);
    this.victoryInnerHalo.setVisible(active);
    this.victoryBurstSprite.setVisible(active);
  }

  public update(deltaMs: number): void {
    for (const slot of this.afterimagePool) {
      if (slot.remainingMs <= 0) continue;
      slot.remainingMs = Math.max(0, slot.remainingMs - deltaMs);
      if (slot.remainingMs <= 0) {
        slot.sprite
          .setActive(false)
          .setVisible(false)
          .setTintMode(Phaser.TintModes.MULTIPLY)
          .clearTint();
      } else {
        const t = slot.remainingMs / slot.durationMs;
        slot.sprite.setAlpha(slot.startAlpha * t);
      }
    }

    if (this.transitionRemainingMs > 0) {
      this.transitionRemainingMs = Math.max(
        0,
        this.transitionRemainingMs - deltaMs
      );
      if (this.transitionRemainingMs <= 0) {
        this.transitionVeil.setVisible(false);
        this.transitionRune.setVisible(false);
      } else {
        const t = this.transitionRemainingMs / this.transitionDurationMs;
        this.transitionVeil.setAlpha(0.72 * t);
        this.transitionRune.setAlpha(0.85 * t);
      }
    }

    if (this.victoryActive) {
      this.victoryElapsedMs += deltaMs;
      const pulse = 0.5 + 0.5 * Math.sin(this.victoryElapsedMs * 0.004);
      this.victoryOuterHalo.setAlpha(0.1 + pulse * 0.08);
      this.victoryInnerHalo.setAlpha(0.12 + pulse * 0.1);
      this.victoryBurstSprite.setAlpha(0.62 + pulse * 0.22);
      this.victoryBurstSprite.setScale(1.94 + pulse * 0.12);
    }
  }
}
