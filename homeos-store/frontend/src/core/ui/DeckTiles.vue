<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getDeckCache, isDeckCacheFresh, setDeckCache, type DeckTile } from "@store/core/utils/deck-cache";

const props = defineProps<{ page: string }>();
const emit = defineEmits<{ loaded: [] }>();

const tiles = ref<DeckTile[]>([]);
const now = ref(Date.now());
const deckRoot = ref<HTMLElement | null>(null);
let timer: number | undefined;
let tickInterval = 0;
let mounted = false;
let isVisible = true;
let observer: IntersectionObserver | null = null;

function stopTimer() {
  if (timer === undefined) return;
  window.clearInterval(timer);
  timer = undefined;
}
function startTimer() {
  if (!mounted || !tickInterval || timer !== undefined || document.hidden || !isVisible) return;
  timer = window.setInterval(() => {
    now.value = Date.now();
  }, tickInterval);
}
function handleVisibilityChange() {
  if (document.hidden) stopTimer();
  else startTimer();
}

let calm = false;
function detectCalm() {
  calm = window.matchMedia("(prefers-reduced-motion: reduce), (pointer: coarse), (hover: none)").matches;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function elapsed(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return "刚刚启动";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}时${minutes % 60}分`;
  return `${Math.floor(hours / 24)}天${hours % 24}时`;
}

function renderTile(tile: DeckTile): string {
  if (tile.hook === "clock") {
    const d = new Date(now.value);
    const stamp = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return calm ? stamp : `${stamp}:${pad(d.getSeconds())}`;
  }
  if (tile.hook === "uptime") {
    const since = tile.since ? Date.parse(tile.since) : Number.NaN;
    if (Number.isNaN(since)) return tile.text || "—";
    return elapsed((now.value - since) / 1000);
  }
  return tile.text;
}

const PLACEHOLDER_TILES: { tile: DeckTile; text: string }[] = [
  { tile: { label: "", text: "", spark: "is-none" }, text: "" },
  { tile: { label: "", text: "", spark: "is-none" }, text: "" },
  { tile: { label: "", text: "", spark: "is-none" }, text: "" },
  { tile: { label: "", text: "", spark: "is-none" }, text: "" },
];

const rendered = computed<{ tile: DeckTile; text: string }[]>(() =>
  tiles.value.length ? tiles.value.map((tile) => ({ tile, text: renderTile(tile) })) : PLACEHOLDER_TILES,
);

async function load() {
  try {
    const response = await fetch(`/store/v1/shell/deck?page=${encodeURIComponent(props.page)}`, {
      credentials: "same-origin",
    });
    if (!response.ok) {
      emit("loaded");
      return;
    }
    const data = (await response.json()) as { tiles?: DeckTile[] };
    tiles.value = data.tiles || [];
    setDeckCache(props.page, tiles.value);
  } catch {
    // 刷新失败且没有缓存时保持空态；已有缓存（含过期缓存）继续展示，避免界面闪空。
    if (!tiles.value.length) tiles.value = [];
  }
  // 甲板是首屏里最晚撑开布局的一块：消费方需要在这一刻重新对齐 hash 锚点。
  emit("loaded");
}

onMounted(async () => {
  mounted = true;
  detectCalm();
  document.addEventListener("visibilitychange", handleVisibilityChange);
  if (typeof IntersectionObserver === "function" && deckRoot.value) {
    observer = new IntersectionObserver((entries) => {
      isVisible = entries[entries.length - 1]?.isIntersecting ?? true;
      if (isVisible) startTimer();
      else stopTimer();
    });
    observer.observe(deckRoot.value);
  }
  // 缓存优先：命中即首帧渲染；TTL 内直接短路请求，过期后先用旧值再后台刷新。
  const cached = getDeckCache(props.page);
  if (cached) tiles.value = cached;
  if (cached && isDeckCacheFresh(props.page)) {
    emit("loaded");
  } else {
    await load();
  }
  if (!mounted || !tiles.value.some((tile) => tile.hook)) return;
  tickInterval = calm ? 30_000 : 1_000;
  startTimer();
});

onBeforeUnmount(() => {
  mounted = false;
  stopTimer();
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <!-- 容器常驻（不再 `v-if="tiles.length"`）：数据未到时用四格同构占位把高度占住，数据到了只换文本、不动布局。见 script 里 PLACEHOLDER_TILES 的说明。 -->
  <div
    ref="deckRoot"
    class="hos-deck"
    :class="{ 'is-pending': !tiles.length }"
    role="group"
    aria-label="服务状态读数"
    :aria-busy="tiles.length ? undefined : 'true'"
  >
    <span class="hos-deck__scan" aria-hidden="true"></span>
    <div v-for="(item, index) in rendered" :key="index" class="hos-deck__tile">
      <span class="hos-deck__label">{{ item.tile.label }}</span>
      <span class="hos-deck__value">
        {{ item.text }}<span v-if="item.tile.unit" class="hos-deck__unit">{{ item.tile.unit }}</span>
      </span>
      <span class="hos-deck__spark" :class="item.tile.spark || 'is-mid'" aria-hidden="true"></span>
    </div>
  </div>
</template>
