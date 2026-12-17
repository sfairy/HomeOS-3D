<script setup lang="ts">
import { nextTick, watch } from "vue";
import { useRoute } from "vue-router";
import CapabilityIndex from "@store/features/storefront/home/CapabilityIndex.vue";
import HomeCta from "@store/features/storefront/home/HomeCta.vue";
import HomeHero from "@store/features/storefront/home/HomeHero.vue";
import ModuleBoard from "@store/features/storefront/home/ModuleBoard.vue";
import HomePricing from "@store/features/storefront/home/HomePricing.vue";
import HomeSetup from "@store/features/storefront/home/HomeSetup.vue";
import HomeTrust from "@store/features/storefront/home/HomeTrust.vue";
import { useCatalogStore } from "@store/features/storefront/catalog/store";
import { scrollToHash } from "@store/shared/hash-scroll";

const route = useRoute();
const catalog = useCatalogStore();

watch(
  () => catalog.loaded,
  async (loaded) => {
    if (!loaded || !route.hash) return;
    await nextTick();
    await nextTick();
    scrollToHash(route.hash);
  },
  { immediate: true },
);
</script>

<template>
  <!-- 首页只做组合：每个区块自己取 `useHomeView()` 的视图模型，文案在 `content/home.ts`。 -->
  <main class="hb-store-main hb-store-main--flush" data-store-page="home">
    <HomeHero />
    <HomePricing />
    <CapabilityIndex />
    <ModuleBoard />
    <HomeSetup />
    <HomeTrust />
    <HomeCta />
  </main>
</template>
