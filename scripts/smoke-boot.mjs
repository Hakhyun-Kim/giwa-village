// 부팅 스모크 — 배포 전 회귀 게이트. 첫 방문자가 보는 것을 그대로 확인한다.
//
// 검사하는 것 (전부 "판단"이 아니라 "부팅"):
//   ① 마을이 뜬다 — 캔버스·HUD·노점·NPC
//   ② 온보딩(촌장의 부탁)이 첫 방문자에게 보인다
//   ③ 환영 카드에 답하면 풍류가 함께 켜진다 (효과음이 얹히는 컨텍스트)
//   ④ 미처리 예외 0건, 우리 코드에서 난 콘솔 에러 0건
//   ⑤ 룸 서버가 꺼져 있으면 조용히 서버 없이 돈다 — 표시는 "서버 없이", /matchmake 요청 0건
//
// 일부러 검사하지 않는 것: 온체인 읽기의 성공 여부. 공개 테스트넷 RPC는
// 레이트리밋·리플리카 지연이 일상이라, 그걸 게이트에 넣으면 게이트가 남의 사정으로
// 빨간불이 되고 곧 아무도 안 본다. RPC 호스트에서 온 에러는 걸러낸다.
//
// 로컬: npm run build -w client (VITE_DEMO=1) 후 npm run smoke:boot
//       CI 는 VITE_WS_URL=ws://127.0.0.1:2599(닫힌 포트)로 빌드한다 — 꺼진 시연 서버 갈래까지 본다.
//       설치된 Chrome을 재사용하므로 브라우저 다운로드가 필요 없다.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright";
// 주민 걸음 기준은 구운 표에서 읽는다 — 스모크에 숫자 사본을 만들지 않기 위해
import { WORLD_FILE } from "./lib/world.mjs";

const PORT = 4179;
const RPC_HOST = "giwa.io"; // 공개 테스트넷 RPC·포셋·익스플로러 — 우리 결함이 아니다
const DEAD_SERVER = "127.0.0.1:2599"; // CI 빌드가 가리키는 꺼진 룸 서버 — 거절당하는 것이 정상이다(.github/workflows/pages.yml)

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
function must(cond, msg) {
  if (!cond) fails.push(msg);
  console.log(`${cond ? "✅" : "❌"} ${msg}`);
}

function startPreview() {
  // vite를 node로 직접 실행 — npm 래퍼의 셸 차이(윈도우/리눅스) 없이 같은 경로로 돈다
  const child = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "preview", "client", "--port", String(PORT), "--strictPort"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr.on("data", (d) => process.stderr.write(`[preview] ${d}`));
  return child;
}

async function waitServer(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // 아직 안 뜸 — 재시도
    }
    await wait(500);
  }
  throw new Error(`프리뷰 서버가 뜨지 않음: ${url}`);
}

/** 콘솔 error + 미처리 예외. 테스트넷 RPC발 잡음은 뺀다 (by-design) */
function collectErrors(page) {
  const errors = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const url = m.location()?.url ?? "";
    const text = m.text();
    if ((url + text).includes(RPC_HOST)) return;
    if ((url + text).includes(DEAD_SERVER)) return;
    if (/favicon|apple-touch-icon/.test(url + text)) return;
    errors.push(`[console] ${text}${url ? ` ← ${url}` : ""}`);
  });
  page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

const browser = await chromium.launch({
  headless: true,
  // CI(리눅스 러너)는 GPU가 없어 소프트웨어 WebGL — 최신 크로미엄은 명시 플래그가 필요하다
  args: ["--enable-unsafe-swiftshader"],
  // 로컬은 설치된 Chrome 재사용, CI는 러너가 받아 둔 chromium
  ...(process.env.CI ? {} : { channel: process.env.SMOKE_CHANNEL || "chrome" }),
});
const server = startPreview();

try {
  await waitServer(`http://localhost:${PORT}/`);
  // 새 컨텍스트 = 빈 localStorage. 개발자 브라우저에는 이미 온보딩 진행 기록이
  // 남아 있어, 그대로 검사하면 "첫 방문자에게만 나는 문제"를 영영 못 잡는다.
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  // 오디오 그래프를 밖에서 들여다볼 창구. 앱 코드가 돌기 전에 심어야 컨텍스트를 잡는다.
  // (소리는 귀로만 확인되므로, 무엇이 실제로 세워졌는지는 이렇게만 알 수 있다)
  await ctx.addInitScript(() => {
    const Orig = window.AudioContext;
    window.__audio = { osc: 0, buf: 0, conv: 0, panner: 0, comp: 0, ctx: null };
    window.AudioContext = function (...a) {
      const c = new Orig(...a);
      window.__audio.ctx = c;
      return c;
    };
    window.AudioContext.prototype = Orig.prototype;
    const P = Orig.prototype;
    for (const [key, method] of [
      ["osc", "createOscillator"],
      ["buf", "createBufferSource"],
      ["conv", "createConvolver"],
      ["panner", "createPanner"],
      ["comp", "createDynamicsCompressor"],
    ]) {
      const orig = P[method];
      P[method] = function (...a) {
        window.__audio[key]++;
        return orig.apply(this, a);
      };
    }
  });
  const page = await ctx.newPage();
  const errors = collectErrors(page);
  // 계측은 smoke 에서 꺼져 있어야 한다(guide/ANALYTICS.md) — 키를 넣고 빌드해도 자동화에서는 보내지 않는다
  const beacons = [];
  page.on("request", (r) => { if (/\/batch\/?$/.test(new URL(r.url()).pathname)) beacons.push(r.url()); });
  // 룸 서버 — 상태 확인(GET /)만 하고, 답이 없으면 /matchmake 를 두드리지 않아야 한다
  const probes = [], matchmake = [];
  page.on("request", (r) => {
    if (r.url().includes(DEAD_SERVER)) probes.push(r.url());
    if (r.url().includes("/matchmake/")) matchmake.push(r.url());
  });

  // ?rafshim: 헤드리스에서 배경 탭 스로틀로 프레임이 멈추는 것을 막는다
  await page.goto(`http://localhost:${PORT}/?rafshim&debug`, {
    waitUntil: "domcontentloaded",
  });

  await page.waitForSelector("canvas", { timeout: 30000 });
  must(true, "3D 캔버스 부팅");

  await page.waitForFunction(
    () => window.__giwa?.ready?.() === true,
    undefined,
    { timeout: 60000 },
  );
  const snap = await page.evaluate(() => {
    const s = window.__giwa.state();
    return {
      status: s.status,
      stalls: s.stalls.length,
      online: s.onlineCount,
      npcs: Object.keys(s.players).filter(id => id.startsWith("npc-")).length,
      wallet: !!s.walletAddress,
      pos: window.__giwa.pos(),
    };
  });
  must(snap.status === "connected", `마을 입장 (status=${snap.status})`);
  must(snap.stalls >= 1, `노점이 선다 (${snap.stalls}개)`);
  must(snap.npcs >= 2, `NPC 주민이 산다 (${snap.npcs}명 · 접속자와 구분)`);
  must(snap.wallet, "데모 버너 지갑 생성");
  must(!!snap.pos, `내 아바타 위치 (${snap.pos?.x}, ${snap.pos?.z})`);

  // 환영 카드 — 첫 방문자에게 "자동으로 둘러볼까요?"를 딱 한 번 묻는다.
  // 처음 온 사람이 무엇을 눌러야 할지 모르는 것이 가장 흔한 이탈이므로,
  // 이게 안 뜨는 회귀는 게이트로 잡는다. 여기서는 "직접"을 골라 아래 검사를 잇는다.
  const welcome = await page
    .waitForSelector(".welcome-card", { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  must(welcome, "환영 카드가 첫 방문자에게 뜬다 (자동 시연 여부를 묻는다)");
  if (welcome) {
    await page.locator("button.welcome-no").click();
    const answer = await page.evaluate(() => localStorage.getItem("giwa-welcome"));
    must(answer === "self", `한 번 답하면 다시 묻지 않는다 (giwa-welcome=${answer})`);
    const gone = await page.locator(".welcome-card").count();
    must(gone === 0, `카드가 사라진다 (남은 ${gone}개)`);
  }

  // 첫 방문자 온보딩 — 이게 조용히 사라지면 신규 유저는 뭘 할지 모른 채 나간다
  const quest = await page
    .waitForSelector(".quest-card", { timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  must(quest, "촌장의 부탁(온보딩)이 첫 방문자에게 보인다");

  // 시연 서버는 창에만 뜬다 — 없거나 꺼져 있으면 첫 방문자는 아무것도 모른 채 서버 없이 논다
  const serverless = await page
    .waitForSelector(".server-dot.offline", { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  must(serverless, "룸 서버가 없거나 꺼져 있으면 ‘서버 없이 마을 진행 중’으로 선다");

  // 풍류 — 자동재생 정책상 사용자 제스처 안에서만 열리는데, 환영 카드 답변이
  // 곧 첫 제스처다. 그래서 따로 누르지 않아도 이 시점엔 이미 켜져 있어야 한다.
  // (HUD의 풍류 버튼은 끄고 켜는 창구로 남는다)
  const pref = await page.evaluate(() => localStorage.getItem("giwa-ambience"));
  must(pref === "1", `환영 카드 선택이 풍류를 함께 켠다 (pref=${pref})`);

  // 배경음이 상태를 따라가는가. 소리는 귀로만 확인되므로 실제로 예약되는 오디오
  // 노드를 센다 — 마을은 가야금뿐(북 0), 도깨비 곁은 북이 붙는다.
  const track = await page.evaluate(async () => {
    const spy = { osc: 0, buf: 0 };
    const AC = AudioContext.prototype;
    const [osc, buf] = [AC.createOscillator, AC.createBufferSource];
    AC.createOscillator = function (...a) {
      spy.osc++;
      return osc.apply(this, a);
    };
    AC.createBufferSource = function (...a) {
      spy.buf++;
      return buf.apply(this, a);
    };
    // 표본의 길이는 벽시계가 아니라 **오디오 시계**로 잰다 — 스케줄러가 오디오 시계 위에서
    // 예약하므로, 느린 CI 러너에서 오디오 시계가 벽시계보다 늦게 가면 2.5초(벽시계)
    // 안에 예약이 둘뿐이라 배포가 조용히 막혔다(2026-09-26). 오디오 2.5초를 채우되
    // 벽시계 10초에서 끊고, 시계가 아예 돌지 않으면 그것을 따로 말한다.
    const ctx = window.__audio?.ctx;
    const clock = () => (ctx ? ctx.currentTime : performance.now() / 1000);
    const sample = async (mood, hp) => {
      window.__giwa.mood(mood, hp);
      await new Promise((r) => setTimeout(r, 400));
      const from = { ...spy };
      const t0 = clock(), w0 = performance.now();
      while (clock() - t0 < 2.5 && performance.now() - w0 < 10000) {
        await new Promise((r) => setTimeout(r, 100));
      }
      return { osc: spy.osc - from.osc, buf: spy.buf - from.buf, secs: clock() - t0 };
    };
    const village = await sample("village", 1);
    const hunt = await sample("hunt", 0.1); // 빈사 — 가장 빠른 트랙
    window.__giwa.mood("village", 1);
    return { village, hunt };
  });
  // 마을 트랙은 여백이 3~6초라 짧은 표본이 통째로 침묵일 수 있다 — 그걸 게이트로
  // 삼으면 가끔 빨간불이 되고, 그러면 곧 아무도 안 본다. 확정적인 것만 본다:
  // 토벌 트랙은 두 스텝마다 북이 반드시 울리므로 마을보다 확실히 촘촘하다.
  // (무엇이 북이고 무엇이 가야금인지는 세지 않는다 — 가야금도 버퍼로 울린 뒤로
  //  노드 종류로는 구분되지 않고, 구분하려 들면 테스트가 구현을 따라다니게 된다)
  const nodes = (s) => s.osc + s.buf;
  must(track.hunt.secs >= 1, `오디오 시계가 돈다 (벽시계 10초 동안 오디오 ${track.hunt.secs.toFixed(2)}초)`);
  must(nodes(track.hunt) >= 4, `풍류가 실제로 소리를 예약한다 (토벌 ${nodes(track.hunt)}개 / 오디오 ${track.hunt.secs.toFixed(1)}초)`);
  must(
    nodes(track.hunt) > nodes(track.village) + 2,
    `토벌이 마을보다 촘촘하다 (마을 ${nodes(track.village)} → 토벌 ${nodes(track.hunt)})`,
  );

  // 믹서가 실제로 서는가 — 컴프레서 하나로 모으고, 마당 울림(리버브)을 태운다.
  // 이게 없으면 소리가 겹칠 때 찢어지고, 전부 "스피커에서 나는 소리"로 들린다.
  const graph = await page.evaluate(() => ({ ...window.__audio, ctx: undefined }));
  must(graph.comp === 1, `믹서 버스가 하나로 모인다 (컴프레서 ${graph.comp}개)`);
  must(graph.conv === 1, `마당 울림이 걸린다 (리버브 ${graph.conv}개)`);

  // 반입한 소리 조각이 실제로 로드되고, 모닥불이 **자리 소리**로 걸리는가.
  // (파일이 없으면 panner가 0이고, 그때도 마을은 조용해지지 않아야 한다)
  await page
    .waitForFunction(() => window.__audio.panner > 0, undefined, { timeout: 15000 })
    .catch(() => {});
  const fire = await page.evaluate(() => window.__audio.panner);
  must(fire > 0, `모닥불이 자리 소리로 걸린다 (panner ${fire}개)`);

  // 귀가 아바타를 따라가는가 — 카메라에 귀를 달면 모닥불 옆에 서도 소리가 멀리서 난다
  const ears = await page.evaluate(async () => {
    const l = window.__audio.ctx?.listener;
    if (!l?.positionX) return null;
    const read = () => ({ x: +l.positionX.value.toFixed(2), z: +l.positionZ.value.toFixed(2) });
    window.__giwa.teleport(-9, 12);
    await new Promise((r) => setTimeout(r, 500));
    const near = read();
    window.__giwa.teleport(26, -6);
    await new Promise((r) => setTimeout(r, 500));
    const far = read();
    // 첫 등장 자리로 돌려놓는다 — 뒤에 오는 검사들이 "화면에 보이는 것"을 보기 때문
    window.__giwa.teleport(0, 5);
    await new Promise((r) => setTimeout(r, 700));
    return { near, far };
  });
  must(
    !!ears && Math.hypot(ears.near.x + 9, ears.near.z - 12) < 1.5 && ears.far.x > 20,
    `귀가 아바타를 따라간다 (${ears ? `${ears.near.x},${ears.near.z} → ${ears.far.x},${ears.far.z}` : "리스너 없음"})`,
  );

  // 게임필 — 도깨비 이름표와 떠오르는 숫자. 연출만 흉내 내므로 가스가 들지 않는다.
  // 도깨비 상태는 공개 RPC에서 온다. 못 읽었거나 이번 주 도깨비가 이미 잡혔으면
  // **건너뛴다** — 남의 사정으로 게이트가 빨간불이 되면 곧 아무도 안 보기 때문.
  const bossState = await page.evaluate(() => window.__giwa.state().boss);
  const bossTag = bossState?.slain === false && (await page
    .waitForSelector(".boss-tag", { timeout: 20000 })
    .then(() => true)
    .catch(() => false));
  if (!bossState) console.log("⏭ 도깨비 상태를 아직 못 읽었다 (공개 RPC) — 이름표 검사 건너뜀");
  else if (bossState.slain) console.log("⏭ 이번 주 도깨비는 이미 잡혔다 — 이름표 검사 건너뜀");
  else must(bossTag, "도깨비 이름표(체력바)가 뜬다");
  if (bossTag) {
    await page.evaluate(() => window.__giwa.bossHit(123));
    const dmg = await page
      .waitForSelector(".boss-dmg", { timeout: 3000 })
      .then((el) => el.textContent())
      .catch(() => null);
    must(dmg?.includes("123") ?? false, `떠오르는 데미지 숫자 (${dmg ?? "없음"})`);
    // 풀이 새지 않는지 — 애니메이션이 끝나면 스스로 사라져야 한다
    await wait(1600);
    const left = await page.locator(".boss-dmg").count();
    must(left === 0, `숫자가 스스로 사라진다 (남은 ${left}개)`);
  }

  // 주민 걸음 — 충돌을 넣은 뒤 튀던 것. 좌표를 시간에 따라 찍어야만 보인다.
  //
  // 표본을 고정 길이로 끊지 않는 이유: 주민은 2~10초씩 쉬었다 걷는다(wander.ts).
  // 2.4초짜리 창이 여섯 명 모두의 '쉬는 참'과 겹칠 확률이 2% 남짓이라, 고정 창으로
  // 재면 게이트가 가끔 남의 사정으로 빨간불이 된다(실제로 한 번 그랬다).
  // 그래서 걸음이 보이면 그 자리에서 끊고, 안 보이면 15초까지 기다린다 —
  // 15초를 다 쓰고도 아무도 안 걸으면 그건 흔들림이 아니라 진짜 회귀다.
  //
  // 튐은 속도(m/s)로 재지 않는다. 시뮬은 50ms 고정 틱이라 한 걸음이 정확히 0.12m인데,
  // 100ms 표본에 틱이 둘 들어올 때도 셋 들어올 때도 있다 — 같은 걸음이 2.4m/s로도
  // 3.6m/s로도 읽힌다. 한계를 4m/s로 두면 여유가 11%뿐이라 언젠가 앨리어싱만으로
  // 빨간불이 되고(실측 3.59m/s까지 봤다), 반대로 러너에서 타이머가 늘어져 한 표본이
  // 수 초를 덮으면 속도가 평균으로 뭉개져 아무것도 못 잡는다(CI에서 0.47m/s를 봤다).
  // 그래서 "그 시간에 갈 수 있었던 최대 걸음"과 견준다 — 표본 간격이 늘어지든
  // 줄어들든 기준이 함께 움직이므로, 남는 것은 진짜 튐뿐이다.
  const npc = JSON.parse(fs.readFileSync(WORLD_FILE, "utf8")).world.npc;
  const walk = await page.evaluate(async ({ speed, tickMs }) => {
    const MIN = 24; // 2.4초 — 튀는 프레임을 잡으려면 이만큼은 찍는다
    const MAX = 150; // 15초에서 끊는다
    const STEP = (speed * tickMs) / 1000; // 한 틱 보폭
    let prev = null;
    let prevAt = 0;
    let over = 0; // 걸음 예산 대비 최악 — 표본 앨리어싱의 상한이 1.0이다
    let moved = 0;
    let count = 0;
    let secs = 0;
    let gap = 0; // 표본이 가장 늘어진 간격 — 검사가 잠들었는지 로그로 남긴다
    const started = performance.now();
    for (let i = 0; i < MAX; i++) {
      const at = performance.now();
      const pos = window.__giwa.remotes();
      if (i === 0) count = Object.keys(pos).length;
      const dt = (at - prevAt) / 1000;
      if (prev && dt > 0) {
        // 표본 경계에 걸치면 틱이 하나 더 들어온다 — 그 한 걸음을 예산에 얹는다
        const budget = speed * dt + STEP;
        gap = Math.max(gap, dt);
        for (const [id, b] of Object.entries(pos)) {
          const a = prev[id];
          if (!a) continue;
          const d = Math.hypot(b.x - a.x, b.z - a.z);
          moved += d;
          over = Math.max(over, d / budget);
        }
      }
      prev = pos;
      prevAt = at;
      secs = (at - started) / 1000;
      if (i + 1 >= MIN && moved > 0.5) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return { over, moved, count, secs, gap };
  }, npc);
  must(
    walk.count >= 1 && walk.moved > 0.5,
    `주민이 실제로 걷는다 (${walk.count}명 · ${walk.moved.toFixed(1)}m / ${walk.secs.toFixed(1)}초)`,
  );
  // 1.0이 앨리어싱의 상한이고 진짜 튐은 3배를 넘는다(막힌 틱이 한꺼번에 반영되던
  // 그 회귀가 그랬다). 사이를 1.6에서 끊는다 — 노점이 몸 위에 새로 열려 한 번
  // 밀려나는 정도는 통과시키되, 순간이동은 잡는 자리다.
  must(
    walk.over < 1.6,
    `걸음이 튀지 않는다 (걸음 예산의 ${walk.over.toFixed(2)}배 · 표본 최대 ${(walk.gap * 1000).toFixed(0)}ms)`,
  );

  // 충돌 — 실제 프레임 위에서만 드러난다(로직은 npm test가 따로 본다).
  // 한옥 한가운데에 떨어뜨려 놓고, 프레임이 스스로 밖으로 밀어내는지 본다.
  const wall = await page.evaluate(() => window.__giwa.walls().find((c) => c.kind === "box"));
  const escaped = await page.evaluate(async (w) => {
    window.__giwa.teleport(w.x, w.z);
    await new Promise((r) => setTimeout(r, 600));
    const p = window.__giwa.pos();
    return { dist: Math.hypot(p.x - w.x, p.z - w.z), stuck: window.__giwa.blocked(p.x, p.z) };
  }, wall);
  must(
    escaped.dist > 1 && !escaped.stuck,
    `벽 안에서 빠져나온다 (${escaped.dist.toFixed(2)}m 밀려남)`,
  );

  // 걸어서 분수로 돌진 — 통과하지 못해야 한다
  const rammed = await page.evaluate(() => window.__giwa.teleport(0, 8));
  await page.keyboard.down("KeyW");
  await wait(1600);
  await page.keyboard.up("KeyW");
  const after = await page.evaluate(() => window.__giwa.pos());
  const fromCenter = Math.hypot(after.x, after.z);
  must(rammed && fromCenter > 2.5, `분수를 통과하지 못한다 (중심에서 ${fromCenter.toFixed(2)}m)`);
  must(after.z < 7.9, `걷기는 그대로 된다 (z 8 → ${after.z.toFixed(2)})`);

  // 환영 카드의 "예" 갈래 — 잔액 0인 첫 방문자가 고르는 길이다. 여기서 시연이
  // 터지면 처음 온 사람이 정확히 그것만 보게 되므로, 첫 자막까지는 확인한다.
  // (전체 시연은 몇 분짜리라 게이트에 넣지 않는다 — 시작과 중단만 본다)
  await page.evaluate(() => localStorage.removeItem("giwa-welcome"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => window.__giwa?.ready?.() === true,
    undefined,
    { timeout: 60000 },
  );
  await page.waitForSelector("button.welcome-yes", { timeout: 15000 });
  await page.locator("button.welcome-yes").click();
  const started = await page
    .waitForSelector(".sc-bar", { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  must(started, "‘자동으로 둘러보기’를 고르면 시연이 그 자리에서 시작한다");
  const hidden = await page.locator(".quest-card").count();
  must(hidden === 0, `시연 중에는 촌장의 부탁이 비켜 준다 (남은 ${hidden}개)`);
  await page.keyboard.press("Escape");
  const back = await page
    .waitForSelector(".quest-card", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  must(back, "ESC로 멈추면 촌장의 부탁이 다시 안내를 잇는다");

  // 선택형 온보딩 — 무료 첫걸음 3개를 마친 상태에서 세 갈래가 모두 보여야 한다.
  await page.evaluate(() => {
    localStorage.setItem("giwa-welcome", "self");
    localStorage.setItem("giwa-quest-step", "3");
    localStorage.setItem("giwa-quest-version", "2");
    localStorage.removeItem("giwa-quest-path");
    localStorage.removeItem("giwa-quest-complete");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => window.__giwa?.ready?.() === true,
    undefined,
    { timeout: 60000 },
  );
  await page.waitForSelector(".quest-paths", { timeout: 10000 });
  const paths = await page.locator(".quest-paths button").allTextContents();
  must(
    paths.length === 3 && paths.some((t) => t.includes("장사꾼")) && paths.some((t) => t.includes("원정대")) && paths.some((t) => t.includes("장인")),
    `촌장의 부탁이 세 가지 길을 제시한다 (${paths.length}개)`,
  );
  await page.getByRole("button", { name: /장인의 길/ }).click();
  const artisan = await page.locator(".quest-title").textContent();
  must(artisan?.includes("문양 공방") === true, "고른 길의 첫 부탁으로 이어진다 (장인의 길)");

  // 열린 창은 ESC 로 닫힌다 — 바깥을 누르는 것과 같은 길
  await page.locator(".hud-bag > button").click();
  await page.locator(".hud-bag-menu button").first().click();
  const opened = await page.waitForSelector(".gift-overlay", { timeout: 5000 }).then(() => true).catch(() => false);
  await page.keyboard.press("Escape");
  const closed = await page.waitForSelector(".gift-overlay", { state: "detached", timeout: 3000 }).then(() => true).catch(() => false);
  must(opened && closed, `가방의 창이 ESC 로 닫힌다 (열림 ${opened} · 닫힘 ${closed})`);

  // 지갑 실패 문구는 HUD 에 영영 남지 않는다 — ✕ 로 닫힌다
  await page.evaluate(() => window.__giwa.state().setWalletError("스모크 시험 문구"));
  const errShown = await page.waitForSelector(".hud-error", { timeout: 3000 }).then(() => true).catch(() => false);
  await page.getByRole("button", { name: "오류 닫기" }).click();
  const errGone = await page.waitForSelector(".hud-error", { state: "detached", timeout: 3000 }).then(() => true).catch(() => false);
  must(errShown && errGone, `지갑 실패 문구가 ✕ 로 닫힌다 (뜸 ${errShown} · 닫힘 ${errGone})`);

  // 문양 공방은 dialog 로 읽히고, 칸은 키보드(Tab → Enter)로도 칠해진다
  await page.evaluate(() => window.__giwa.state().setWorkshopOpen(true));
  const wsDialog = await page.getByRole("dialog").count();
  const cell = page.getByRole("button", { name: "칸 1-1" });
  const bgBefore = await cell.evaluate((el) => getComputedStyle(el).backgroundColor);
  await cell.focus();
  await page.keyboard.press("Enter");
  await wait(200);
  const bgAfter = await cell.evaluate((el) => getComputedStyle(el).backgroundColor);
  must(wsDialog === 1 && bgAfter !== bgBefore, `문양 공방이 dialog 로 읽히고 키보드로 칸을 칠한다 (dialog ${wsDialog} · ${bgBefore} → ${bgAfter})`);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".gift-overlay", { state: "detached", timeout: 3000 }).catch(() => {});

  // 창이 떠 있는 동안 E(인사)는 마을에 닿지 않고, 창을 닫으면 다시 닿는다
  const emoteAt = () => page.evaluate(() => { const s = window.__giwa.state(); return s.emotes[s.selfId]?.at ?? 0; });
  await page.evaluate(() => window.__giwa.state().setCouponsOpen(true));
  await page.waitForSelector(".gift-overlay", { timeout: 5000 });
  const emoteBefore = await emoteAt();
  await page.keyboard.press("KeyE");
  await wait(300);
  const behind = await emoteAt();
  await page.keyboard.press("Escape");
  await page.waitForSelector(".gift-overlay", { state: "detached", timeout: 3000 }).catch(() => {});
  await page.keyboard.press("KeyE");
  await wait(300);
  const emoteAfter = await emoteAt();
  must(behind === emoteBefore && emoteAfter > emoteBefore, `창이 떠 있으면 E 가 창 뒤로 새지 않고, 닫으면 다시 인사한다 (창 뒤 ${behind !== emoteBefore ? "샘" : "막힘"} · 닫은 뒤 ${emoteAfter > emoteBefore ? "인사" : "없음"})`);

  // Ctrl · ⌘ 를 쥔 키는 브라우저의 단축키다 — 인사 · 걸음이 마을로 새지 않는다
  // 바로 위에서 낸 인사는 2.4초 뒤 저절로 지워진다. 느린 CI 에서는 그 지움이 아래 두 번의
  // 읽기 사이에 끼어 "인사 샘"으로 잘못 실패했다(2026-12-09) — 먼저 인사가 지워지길 기다린다.
  await page.waitForFunction(() => { const s = window.__giwa.state(); return !s.emotes[s.selfId]; }, null, { timeout: 5000 }).catch(() => {});
  const emoteCtrl = await emoteAt();
  await page.keyboard.press("Control+KeyE");
  await page.keyboard.press("Meta+KeyE");
  await wait(300);
  const emoteCtrlAfter = await emoteAt();
  const posBefore = await page.evaluate(() => window.__giwa.pos());
  await page.keyboard.down("Meta");
  await page.keyboard.down("KeyD");
  await wait(600);
  await page.keyboard.up("KeyD");
  await page.keyboard.up("Meta");
  const posAfter = await page.evaluate(() => window.__giwa.pos());
  const drift = Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z);
  must(emoteCtrlAfter === emoteCtrl && drift < 0.05,
    `Ctrl · ⌘ 단축키는 마을에 닿지 않는다 (인사 ${emoteCtrlAfter === emoteCtrl ? "막힘" : "샘"} · 걸음 ${drift.toFixed(2)}m)`);

  // 온보딩 뒤 오늘의 부탁 — KST 날짜마다 세 무료 행동 중 하나만 고른다.
  await page.evaluate(() => {
    localStorage.setItem("giwa-quest-step", "900");
    localStorage.setItem("giwa-quest-complete", "1");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => window.__giwa?.ready?.() === true,
    undefined,
    { timeout: 60000 },
  );
  await page.waitForSelector(".daily-card", { timeout: 10000 });
  const dailyChoices = await page.locator(".daily-choices button").count();
  must(dailyChoices === 3, `오늘의 장터 부탁이 세 선택지를 준다 (${dailyChoices}개)`);
  if (dailyChoices === 3) await page.locator(".daily-choices button").first().click();
  const chosenDaily = await page.locator(".daily-card.compact").count();
  must(chosenDaily === 1, "오늘의 부탁은 하나를 고르면 고정된다");

  // 서버 없는 공개 데모에서도 산채는 혼자 연습 원정으로 열린다 — shared/expedition.ts 를 브라우저가 직접 돌린다.
  await page.locator(".world-village-entry button").click();
  await page.waitForSelector(".world-entry-card", { timeout: 10000 });
  const walkTo = page.getByRole("button", { name: "다솔 따라 산채 입구로" });
  if (await walkTo.count()) await walkTo.click();
  const practiceReady = await page
    .waitForFunction(() => [...document.querySelectorAll(".world-entry-actions button")]
      .some((b) => b.textContent === "혼자 연습 시작" && !b.disabled), undefined, { timeout: 30000 })
    .then(() => true).catch(() => false);
  must(practiceReady, "서버 없이도 산채 입구에서 ‘혼자 연습 시작’이 켜진다");
  if (practiceReady) {
    await page.getByRole("button", { name: "혼자 연습 시작" }).click();
    const first = await page.evaluate(() => window.__giwa.combat());
    await wait(2000);
    const later = await page.evaluate(() => window.__giwa.combat());
    must(first.zone === "dungeon" && later.zone === "dungeon" && later.players === 1 && later.now - first.now >= 1000,
      `혼자 연습 원정이 이 브라우저에서 돈다 (${first.now} → ${later.now}ms · ${later.phase})`);
    await page.getByRole("button", { name: "들판으로 귀환" }).click();
    const left = await page.evaluate(() => window.__giwa.combat());
    must(left.zone === "field" && left.now === null, "귀환하면 연습 원정이 멈춘다");
    await page.getByRole("button", { name: "마을로 돌아가기" }).click();
  }

  // 몇 초 더 돌려 NPC 이동·주야 사이클·비컨 경로에서 터지는 것이 없는지 본다
  await wait(6000);
  must(beacons.length === 0, `계측이 꺼져 있다 (분석 전송 ${beacons.length}건)`);
  must(matchmake.length === 0, `꺼진 룸 서버에 자리를 청하지 않는다 (/matchmake ${matchmake.length}건 · 상태 확인 ${probes.length}번)`);
  must(errors.length === 0, `콘솔 에러 0 (${errors.length}건)`);
  errors.forEach((e) => console.log("   " + e));

  // 좁은 PC 창(폭 390px) — 아래 조작 안내가 양옆으로 잘리지 않는다
  await page.setViewportSize({ width: 390, height: 700 });
  await page.evaluate(() => window.__giwa.teleport(0, 5));
  await wait(600);
  const hint = await page.evaluate(() => {
    const r = document.querySelector(".hud-hint")?.getBoundingClientRect();
    return r?.width ? [Math.round(r.left), Math.round(r.right), innerWidth] : null;
  });
  must(!!hint && hint[0] >= 0 && hint[1] <= hint[2], `좁은 창에서 아래 조작 안내가 화면 안에 든다 (${hint ? `${hint[0]}~${hint[1]} / ${hint[2]}` : "안내 없음"})`);

  await ctx.close();

  // 가로 휴대폰(844×390 · 터치) — 왼쪽 아래 조이스틱이 부탁 카드를 덮으면 손가락이 카드 대신
  // 조이스틱을 잡는다. 카드의 버튼마다 한가운데를 실제로 누를 수 있는지(맨 위가 그 버튼인지) 본다.
  const phone = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  await phone.addInitScript(() => {
    if (sessionStorage.getItem("smoke-seeded")) return;
    sessionStorage.setItem("smoke-seeded", "1");
    localStorage.setItem("giwa-welcome", "self");
    localStorage.setItem("giwa-quest-version", "2");
    localStorage.setItem("giwa-quest-step", "1");
  });
  const pp = await phone.newPage();
  const covered = async () => {
    await pp.waitForFunction(() => window.__giwa?.ready?.() === true, undefined, { timeout: 60000 });
    await pp.waitForSelector(".quest-card, .daily-card", { timeout: 10000 });
    return pp.evaluate(() => [...document.querySelectorAll(".quest-card button, .daily-card button")].flatMap((b) => {
      const r = b.getBoundingClientRect();
      if (!r.width) return [];
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return b === hit || b.contains(hit) ? [] : [`${b.textContent.trim().slice(0, 12)} → ${hit?.className}`];
    }));
  };
  await pp.goto(`http://localhost:${PORT}/?rafshim&debug`, { waitUntil: "domcontentloaded" });
  const questHid = await covered();
  must(questHid.length === 0, `가로 휴대폰에서 촌장의 부탁 카드가 조이스틱에 가리지 않는다 (${questHid.join(" · ") || "0개"})`);
  await pp.evaluate(() => { localStorage.setItem("giwa-quest-step", "900"); localStorage.setItem("giwa-quest-complete", "1"); });
  await pp.reload({ waitUntil: "domcontentloaded" });
  const dailyHid = await covered();
  must(dailyHid.length === 0, `가로 휴대폰에서 오늘의 부탁 선택지가 조이스틱에 가리지 않는다 (${dailyHid.join(" · ") || "0개"})`);

  // 같은 화면에서 창(노점 · 노점 열기 · 쿠폰함 · 선물)이 위아래로 잘리지 않고, 넘치면 창 안에서 굴러간다
  const clipped = [];
  for (const open of ["s.setStallView(s.stalls[0]?.id ?? null)", "s.setStallOpenDialog(true)", "s.setCouponsOpen(true)"]) {
    await pp.evaluate((code) => new Function("s", code)(window.__giwa.state()), open);
    const m = await pp.waitForSelector(".gift-modal", { timeout: 5000 }).then(() => pp.evaluate(() => {
      const el = document.querySelector(".gift-modal");
      const r = el.getBoundingClientRect();
      const scrolls = el.scrollHeight <= el.clientHeight || getComputedStyle(el).overflowY === "auto";
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), ok: r.top >= 0 && r.bottom <= innerHeight && scrolls };
    })).catch(() => ({ top: NaN, bottom: NaN, ok: false }));
    if (!m.ok) clipped.push(`${open.match(/set(\w+)/)[1]} ${m.top}~${m.bottom}`);
    await pp.keyboard.press("Escape");
    await pp.waitForSelector(".gift-modal", { state: "detached", timeout: 3000 }).catch(() => {});
  }
  must(clipped.length === 0, `가로 휴대폰에서 창이 화면 밖으로 잘리지 않는다 (${clipped.join(" · ") || "노점 · 노점 열기 · 쿠폰함"})`);

  // 세로 휴대폰(390×844) — 왼쪽 위 상태 카드 · 오른쪽 위 지갑 줄 · 오늘의 부탁 카드가 서로 덮지 않는다
  await pp.setViewportSize({ width: 390, height: 844 });
  await wait(500);
  const overlaps = await pp.evaluate(() => {
    const boxes = [".hud-topleft", ".hud-topright", ".daily-card", ".quest-card"]
      .map((sel) => [sel, document.querySelector(sel)?.getBoundingClientRect()])
      .filter(([, r]) => r && r.width && r.height);
    const out = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, ra] = boxes[i], [b, rb] = boxes[j];
      if (ra.left < rb.right && rb.left < ra.right && ra.top < rb.bottom && rb.top < ra.bottom) out.push(`${a}×${b}`);
    }
    return { out, n: boxes.length };
  });
  must(overlaps.n >= 3 && overlaps.out.length === 0, `세로 휴대폰에서 상태 카드 · 지갑 줄 · 부탁 카드가 서로 덮지 않는다 (${overlaps.out.join(" · ") || `${overlaps.n}개 따로`})`);

  // 휴대폰의 근처 안내는 키(X) 대신 오른쪽 아래 단추의 그림(🔥)을 가리킨다 — 누를 X 가 없으니까
  const firePrompt = await pp.evaluate(async () => {
    window.__giwa.teleport(-9, 12);
    await new Promise((r) => setTimeout(r, 800));
    const prompt = document.querySelector(".hud-prompt")?.textContent ?? "";
    const btn = [...document.querySelectorAll(".touch-btn")].some((b) => b.textContent.includes("🔥"));
    return { prompt, btn };
  });
  // 그 안내가 조이스틱 · 단추 · 부탁 카드를 덮지 않고 화면 안에 있다 — 세로와 가로 둘 다
  const promptHits = async () => pp.evaluate(() => {
    const p = document.querySelector(".hud-prompt")?.getBoundingClientRect();
    if (!p?.width) return ["안내 없음"];
    const out = [];
    if (p.left < 0 || p.right > innerWidth || p.bottom > innerHeight) out.push(`화면 밖 ${Math.round(p.left)}~${Math.round(p.right)}`);
    for (const sel of [".joystick", ".touch-actions", ".quest-card", ".daily-card"]) {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      if (r?.width && p.left < r.right && r.left < p.right && p.top < r.bottom && r.top < p.bottom) out.push(sel);
    }
    return out;
  });
  const portraitHits = await promptHits();
  await pp.setViewportSize({ width: 844, height: 390 });
  await wait(500);
  const landscapeHits = await promptHits();
  must(portraitHits.length === 0 && landscapeHits.length === 0,
    `휴대폰의 근처 안내가 조이스틱 · 단추 · 부탁 카드를 덮지 않는다 (세로 ${portraitHits.join("·") || "따로"} / 가로 ${landscapeHits.join("·") || "따로"})`);
  must(/🔥/.test(firePrompt.prompt) && !/\bX\b/.test(firePrompt.prompt) && firePrompt.btn,
    `휴대폰의 모닥불 안내가 키 대신 단추(🔥)를 가리킨다 ("${firePrompt.prompt.slice(0, 30)}" · 단추 ${firePrompt.btn ? "있음" : "없음"})`);
  // 휴대폰의 들판 · 산채도 누를 수 없는 키(F · R · Q)를 말하지 않는다 — 단추로 시작하고 단추로 싸운다
  await pp.evaluate(() => window.__giwa.teleport(0, 5));
  await pp.locator(".world-village-entry button").click();
  await pp.waitForSelector(".world-entry-card", { timeout: 10000 });
  const phoneWalk = pp.getByRole("button", { name: "다솔 따라 산채 입구로" });
  if (await phoneWalk.count()) await phoneWalk.click();
  const phoneReady = await pp
    .waitForFunction(() => [...document.querySelectorAll(".world-entry-actions button")].some((b) => !b.disabled), undefined, { timeout: 30000 })
    .then(() => true).catch(() => false);
  const fieldFine = await pp.locator(".world-fine").first().innerText().catch(() => "");
  let fightWords = "";
  if (phoneReady) {
    await pp.locator(".world-entry-actions button").first().click();
    await pp.waitForSelector(".combat-hotbar", { timeout: 10000 }).catch(() => {});
    fightWords = await pp.evaluate(() =>
      `${document.querySelector(".world-notice")?.textContent ?? ""} | ${document.querySelectorAll(".combat-hotbar kbd").length}kbd`);
    await pp.getByRole("button", { name: "들판으로 귀환" }).click().catch(() => {});
  }
  must(phoneReady && /단추/.test(fieldFine) && !/F 키/.test(fieldFine) && !/\bR로|[1-9]kbd/.test(fightWords),
    `휴대폰의 들판 · 산채 안내가 키 대신 단추를 말한다 ("${fieldFine.slice(0, 24)}" · "${fightWords.slice(0, 60)}")`);
  await phone.close();

  // WebGL 을 못 그리는 브라우저(하드웨어 가속 끔 · 오래된 기기) — 검은 화면 대신 한국어 안내가 뜨고,
  // three 가 문맥을 만들다 죽는 오류(pageerror)가 나지 않는다
  const nogl = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  await nogl.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return /webgl/.test(type) ? null : get.call(this, type, ...rest);
    };
  });
  const np = await nogl.newPage();
  const noglErrors = [];
  np.on("pageerror", (e) => noglErrors.push(e.message.slice(0, 120)));
  await np.goto(`http://localhost:${PORT}/?rafshim`, { waitUntil: "domcontentloaded" });
  const notice = await np.waitForSelector(".no-webgl", { timeout: 15000 }).then((el) => el.innerText()).catch(() => "");
  await wait(1500);
  must(/3D/.test(notice) && noglErrors.length === 0 && (await np.$("canvas")) === null,
    `WebGL 이 없으면 캔버스 대신 안내가 뜨고 오류가 없다 (${noglErrors.join(" · ") || (notice ? "안내 뜸" : "안내 없음")})`);
  await nogl.close();

  // 지갑 주소 복사 — 클립보드가 막힌 브라우저(https 아님 · 권한 거절)에서 "복사됨!"이라고 거짓말하지 않는다
  const clip = await browser.newContext({ viewport: { width: 1024, height: 640 }, permissions: ["clipboard-read", "clipboard-write"] });
  await clip.addInitScript(() => {
    localStorage.setItem("giwa-welcome", "self");
    window.__noclip = false;
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => (window.__noclip ? Promise.reject(new Error("blocked")) : write(t));
    const exec = document.execCommand.bind(document);
    document.execCommand = (...a) => (window.__noclip ? false : exec(...a));
  });
  const cp = await clip.newPage();
  await cp.goto(`http://localhost:${PORT}/?rafshim&debug`, { waitUntil: "domcontentloaded" });
  await cp.waitForFunction(() => window.__giwa?.ready?.() === true, undefined, { timeout: 60000 });
  const addr = cp.locator(".hud .addr").first();
  await cp.evaluate(() => { window.__noclip = true; });
  // 복사는 비동기다 — 글이 바뀔 때까지 기다렸다 읽는다(바로 읽으면 아직 주소가 보인다)
  const labelAfterClick = async () => {
    await addr.click();
    await cp.waitForFunction(() => /복사/.test(document.querySelector(".hud .addr")?.textContent ?? ""), undefined, { timeout: 3000 }).catch(() => {});
    return addr.innerText();
  };
  const blocked = await labelAfterClick();
  await wait(1800);
  await cp.evaluate(() => { window.__noclip = false; });
  const allowed = await labelAfterClick();
  const pasted = await cp.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  must(blocked === "복사 안 됨" && allowed === "복사됨!" && /^0x[0-9a-fA-F]{40}$/.test(pasted),
    `주소 복사가 막히면 '복사 안 됨', 되면 '복사됨!' (${blocked} / ${allowed} / ${pasted ? "클립보드에 주소" : "클립보드 비었음"})`);
  // 노점 열기 — 소수점 아래 19자리 가격은 체인에서 0 wei(공짜 상품)가 된다. 전송 전에 사람 말로 막는다
  await cp.evaluate(() => window.__giwa.state().setStallOpenDialog(true));
  await cp.waitForSelector(".gift-modal", { timeout: 5000 });
  // 창에 이름이 있어야 화면 읽기 프로그램이 "노점 열기 대화 상자"라고 읽는다
  const dialogNamed = await cp.getByRole("dialog", { name: "노점 열기" }).count();
  must(dialogNamed === 1, `노점 열기 창이 이름으로 잡힌다 (${dialogNamed}개)`);
  await cp.getByLabel("노점 이름").fill("스모크 노점");
  await cp.locator(".stall-good-pick").first().click();
  await cp.locator(".stall-good-price").first().fill("0.0000000000000000001");
  await cp.getByRole("button", { name: "노점 개설" }).click();
  const priceWarn = await cp.locator(".gift-warn").innerText({ timeout: 3000 }).catch(() => "");
  must(/18자리/.test(priceWarn), `노점 가격이 0 wei 로 깎이는 값이면 전송 전에 막는다 ("${priceWarn}")`);
  await cp.keyboard.press("Escape");
  await clip.close();
} finally {
  await browser.close();
  if (!server.killed) server.kill();
}

if (fails.length) {
  console.error(`\n💥 스모크 실패 ${fails.length}건:\n- ${fails.join("\n- ")}`);
  process.exit(1);
}
console.log("\n📗 스모크 통과 — 배포해도 좋다.");
