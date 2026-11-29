import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Group, Vector3 } from "three";
import Avatar from "./Avatar";
import { PORTAL_POS, CAMPFIRE_POS, BOSS_POS, collide } from "./collide";
import { sendBeacon } from "../chain/presence";
import { strikeBoss, refreshBoss } from "../chain/boss";
import { touchInput } from "./touch";
import { bossHit, feel, tickFeel } from "./feel";
import { localPos, sendMove } from "../net/colyseus";
import { performSocialEmote } from "./social";
import { useStore } from "../state/store";
import { isVerifiedIdentity, useIdentity } from "../wallet/identity";
import { sfxStep } from "../audio/sfx";
import { syncListener } from "../audio/audio";
import { combatSnapshot, fieldWalk, useWorld } from "../state/world";
import { combatAction, combatFeel, combatInput, interactWorld } from "../net/expedition";
import { clampArena } from "../../../shared/expedition";

const SPEED = 6;
const SEND_INTERVAL = 1 / 15;
/** 한 걸음의 보폭(m) — 이만큼 걸을 때마다 발소리가 한 번 난다 */
const STRIDE = 1.9;

export default function Player() {
  const group = useRef<Group>(null);
  const weapon = useRef<Group>(null);
  const speedRef = useRef(0);
  const keys = useRef<Set<string>>(new Set());
  const sendTimer = useRef(0);
  const lastSent = useRef({ x: NaN, z: NaN, rot: NaN });
  const camTarget = useRef(new Vector3());
  const camDesired = useRef(new Vector3());
  const walked = useRef(0);
  const camera = useThree((s) => s.camera);

  const selfId = useStore((s) => s.selfId);
  const selfName = useStore((s) => s.selfName);
  const selfColor = useStore((s) => s.selfColor);
  const selfHonor = useStore((s) => s.selfHonor);
  const selfTrinket = useStore((s) => s.selfTrinket);
  const selfSitting = useStore((s) => s.selfSitting);
  const selfWear = useStore((s) => s.selfWear);
  const walletAddress = useStore((s) => s.walletAddress);
  // 호패를 건 버너면 이름표가 그 사람의 UP.ID 로 바뀌고, 업비트가 확인한 사람에게만 ✓ 가 붙는다
  const identity = useIdentity(walletAddress);
  const emote = useStore((s) => (s.selfId ? s.emotes[s.selfId] : undefined));

  useEffect(() => {
    const isTyping = () => {
      const el = document.activeElement;
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    };
    // 창(노점 · 쿠폰함 · 공방 …)이 떠 있는 동안 E · F · R · X 는 마을에 닿지 않는다 —
    // 창 뒤에서 인사가 나가고, 도깨비 타격 전송(가스)이 나가고, 던전 창이 겹쳐 뜨던 것을 막는다.
    // 걷기는 그대로 둔다(창을 띄운 채 비켜 서는 것은 해가 없다)
    const dialogOpen = () => !!document.querySelector(".gift-overlay");
    const down = (e: KeyboardEvent) => {
      if (isTyping()) return;
      // Ctrl · ⌘ · Alt 를 쥔 키는 브라우저의 것이다(새로고침 Ctrl+R · 찾기 Ctrl+F · 탭 닫기 ⌘W).
      // 전에는 그 R 이 도깨비 타격 전송(가스)을, F 가 던전 창을 먼저 내보냈다. 또 맥은 ⌘ 를 쥔 동안
      // 다른 키의 keyup 을 주지 않아 ⌘+W 뒤에 아바타가 혼자 계속 걸었다 — 쥐는 순간 걸음도 놓는다.
      if (e.ctrlKey || e.metaKey || e.altKey) {
        keys.current.clear();
        return;
      }
      keys.current.add(e.code);
      if (e.repeat || dialogOpen()) return;
      if (e.code === "KeyF" && interactWorld()) return;
      if (useWorld.getState().zone === "dungeon") {
        if (e.code === "KeyR") combatAction("attack");
        if (e.code === "KeyQ") combatAction("skill");
        return;
      }
      if (e.code === "KeyE") {
        performSocialEmote("👋");
      }
      if (e.code === "KeyF" && useStore.getState().nearPortal) {
        // 길드 코업 던전 — 서버리스(데모)에선 완전 온체인으로 동작
        useStore.getState().setDungeonOpen(true);
      }
      if (e.code === "KeyR" && useStore.getState().nearBoss) {
        // 도깨비 타격 — 쿨다운·데미지는 컨트랙트가 판정
        const b = useStore.getState().boss;
        if (b && !b.slain && Date.now() / 1000 >= b.nextStrikeAt) {
          const id = useStore.getState().selfId;
          if (id) {
            useStore.getState().setEmote(id, "💥");
            const at = useStore.getState().emotes[id]?.at;
            if (at) setTimeout(() => useStore.getState().clearEmote(id, at), 2000);
          }
          // 즉각 반응은 화면이 하고, 얼마나 깎였는지는 체인이 확정한 뒤에
          // 숫자로 뜬다 (refreshBoss가 잔량 차이를 보고 띄운다)
          bossHit();
          void strikeBoss()
            .then(() => refreshBoss())
            .catch(() => {});
        } else if (b && !b.slain) {
          const id = useStore.getState().selfId;
          if (id) {
            const left = Math.max(1, Math.ceil(b.nextStrikeAt - Date.now() / 1000));
            useStore.getState().setSay(id, `🕰 ${left}초 뒤 다시!`);
            const at = useStore.getState().says[id]?.at;
            if (at) setTimeout(() => useStore.getState().clearSay(id, at), 1500);
          }
        }
      }
      if (e.code === "KeyX" && useStore.getState().nearFire) {
        // 모닥불 쬐기 — 앉음 상태는 비컨(코드 4)으로 전파된다
        const next = !useStore.getState().selfSitting;
        useStore.getState().setSelfSitting(next);
        void sendBeacon(next ? 4 : 0, true);
      }
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const blur = () => keys.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const k = keys.current;
    let dx = 0;
    let dz = 0;
    if (k.has("KeyW") || k.has("ArrowUp")) dz -= 1;
    if (k.has("KeyS") || k.has("ArrowDown")) dz += 1;
    if (k.has("KeyA") || k.has("ArrowLeft")) dx -= 1;
    if (k.has("KeyD") || k.has("ArrowRight")) dx += 1;
    // 모바일 가상 조이스틱 (아날로그)
    dx += touchInput.x;
    dz += touchInput.z;

    const zone = useWorld.getState().zone;
    if (Math.hypot(dx,dz)>.05) fieldWalk.active=false;
    if (zone === "field" && fieldWalk.active) {
      const distance=Math.hypot(fieldWalk.x-localPos.x,fieldWalk.z-localPos.z);
      if (distance < .35) fieldWalk.active=false;
      else { dx=(fieldWalk.x-localPos.x)/distance; dz=(fieldWalk.z-localPos.z)/distance; }
    }
    const me = combatSnapshot?.players.find(p => p.id === useWorld.getState().fighterId);
    const el = document.activeElement;
    if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" ||
        (zone === "dungeon" && (!me || me.hp <= 0 || combatSnapshot?.phase === "victory" || combatSnapshot?.phase === "defeat"))) {
      dx = 0; dz = 0;
    }
    if (zone === "dungeon") {
      combatInput(dx,dz);
      if(k.has("KeyR"))combatAction("attack");
      if(k.has("KeyQ"))combatAction("skill");
    }
    if(weapon.current) {
      weapon.current.visible=zone==="dungeon";
      const t=(performance.now()-combatFeel.swingAt)/300;
      weapon.current.rotation.x=t<1&&t>=0?-.8+Math.sin(t*Math.PI)*2.5:0;
    }
    const beforeX = localPos.x;
    const beforeZ = localPos.z;
    const moving = Math.hypot(dx, dz) > 0.05;
    if (moving && useStore.getState().selfSitting) {
      // 움직이면 자동으로 일어난다
      useStore.getState().setSelfSitting(false);
    }
    if (moving) {
      const len = Math.hypot(dx, dz);
      localPos.x += (dx / len) * SPEED * dt;
      localPos.z += (dz / len) * SPEED * dt;
      localPos.rot = Math.atan2(dx, dz);
    }
    // 겹친 만큼 밀어낸다 — 멈춰 있을 때도 부르는 이유는, 순간이동(?debug)이나
    // 나중에 열린 노점 안에 갇히면 스스로 빠져나와야 하기 때문이다.
    if (zone === "village") collide(localPos);
    else if (zone === "field") {
      localPos.x = Math.max(-19,Math.min(19,localPos.x));
      localPos.z = Math.max(-20,Math.min(17,localPos.z));
    } else {
      clampArena(localPos);
      if (me) {
        const error = Math.hypot(localPos.x-me.x, localPos.z-me.z);
        const blend = error > 3 ? 1 : 1-Math.exp(-8*dt);
        localPos.x += (me.x-localPos.x)*blend;
        localPos.z += (me.z-localPos.z)*blend;
        if (!moving) localPos.rot=me.rot;
      }
    }
    speedRef.current = moving ? SPEED : 0;

    // 발소리는 시간이 아니라 **걸은 거리**로 센다. 벽에 막혀 제자리걸음을 하면
    // 소리도 나지 않아야 하고, 속도가 바뀌어도 보폭은 그대로여야 하기 때문.
    if (moving) {
      walked.current += Math.hypot(localPos.x - beforeX, localPos.z - beforeZ);
      if (walked.current >= STRIDE) {
        walked.current = 0;
        sfxStep();
      }
    } else {
      walked.current = STRIDE * 0.8; // 서 있다 떼는 첫 걸음은 바로 난다
    }

    if (group.current) {
      group.current.position.set(localPos.x, 0, localPos.z);
      group.current.rotation.y = localPos.rot;
      group.current.scale.y = zone === "dungeon" && me && me.hp<=0 ? .45 : 1;
    }

    // follow camera
    camTarget.current.set(localPos.x, 0, localPos.z);
    camDesired.current.set(localPos.x, 9.5, localPos.z + 11.5);
    camera.position.lerp(camDesired.current, 1 - Math.pow(0.0001, dt));
    camera.lookAt(camTarget.current.x, 1.4, camTarget.current.z);

    // 귀는 카메라가 아니라 **아바타**에 둔다. 카메라는 뒤에서 내려다보고 있어서,
    // 카메라에 귀를 달면 모닥불 옆에 서도 소리가 저 멀리서 난다.
    syncListener(localPos.x, 1.4, localPos.z, Math.sin(localPos.rot), 0, Math.cos(localPos.rot));

    // 타격감 — 누적한 흔들림을 제곱해 쓴다. 작은 흔들림은 더 작아지고 큰 것만
    // 남으므로, 잔진동이 화면을 계속 떨게 하지 않는다.
    tickFeel(dt);
    if (feel.shake > 0.001) {
      const s2 = feel.shake * feel.shake;
      camera.position.x += (Math.random() - 0.5) * s2 * 1.8;
      camera.position.y += (Math.random() - 0.5) * s2 * 1.1;
    }

    // portal proximity
    const near =
      zone === "village" && Math.hypot(localPos.x - PORTAL_POS[0], localPos.z - PORTAL_POS[2]) < 4.5;
    if (near !== useStore.getState().nearPortal) {
      useStore.getState().setNearPortal(near);
    }

    // campfire proximity
    const nearFire =
      zone === "village" && Math.hypot(localPos.x - CAMPFIRE_POS[0], localPos.z - CAMPFIRE_POS[2]) < 3.2;
    if (nearFire !== useStore.getState().nearFire) {
      useStore.getState().setNearFire(nearFire);
    }

    // boss proximity
    const nearBoss =
      zone === "village" && Math.hypot(localPos.x - BOSS_POS[0], localPos.z - BOSS_POS[2]) < 4.5;
    if (nearBoss !== useStore.getState().nearBoss) {
      useStore.getState().setNearBoss(nearBoss);
    }

    // throttled network send
    sendTimer.current += dt;
    if (sendTimer.current >= SEND_INTERVAL) {
      sendTimer.current = 0;
      const last = lastSent.current;
      if (
        last.x !== localPos.x ||
        last.z !== localPos.z ||
        last.rot !== localPos.rot
      ) {
        sendMove(localPos.x, localPos.z, localPos.rot);
        lastSent.current = { x: localPos.x, z: localPos.z, rot: localPos.rot };
      }
    }
  });

  if (!selfId) return null;

  return (
    <group ref={group}>
      <group ref={weapon} position={[.55,1,.3]} visible={false}>
        <mesh position={[0,.1,.4]} rotation={[Math.PI/2,0,0]}><boxGeometry args={[.12,.95,.12]}/><meshStandardMaterial color="#dedab6" metalness={.5} roughness={.35}/></mesh>
        <mesh position={[0,.1,0]}><boxGeometry args={[.4,.1,.12]}/><meshStandardMaterial color="#c6a45c"/></mesh>
      </group>
      <Avatar
        color={selfColor}
        name={identity?.name ?? (selfName || "나")}
        emote={emote?.icon}
        verified={isVerifiedIdentity(identity)}
        speedRef={speedRef}
        honor={selfHonor ?? undefined}
        trinket={selfTrinket ?? undefined}
        sitting={selfSitting}
        wear={selfWear ?? undefined}
      />
    </group>
  );
}
