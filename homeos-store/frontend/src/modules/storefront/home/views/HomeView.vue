<script setup lang="ts">
import { nextTick, watch } from "vue";
import { useRoute } from "vue-router";
import CapabilityIndex from "@store/modules/storefront/home/components/CapabilityIndex.vue";
import HomeCta from "@store/modules/storefront/home/components/HomeCta.vue";
import HomeHero from "@store/modules/storefront/home/components/HomeHero.vue";
import ModuleBoard from "@store/modules/storefront/home/components/ModuleBoard.vue";
import HomePricing from "@store/modules/storefront/home/components/HomePricing.vue";
import HomeSetup from "@store/modules/storefront/home/components/HomeSetup.vue";
import HomeTrust from "@store/modules/storefront/home/components/HomeTrust.vue";
import { useCatalogStore } from "@store/modules/storefront/catalog/stores/store";
import { provideHomeView } from "@store/modules/storefront/home/composables/use-home-view";
import { scrollToHash } from "@store/core/utils/hash-scroll";

const route = useRoute();
const catalog = useCatalogStore();
provideHomeView();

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
