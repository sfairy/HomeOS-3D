<!-- 用户档案面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="profiles"
    icon-key="monitor"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="profiles-hub"
    body-class="profiles-hub__body"
  >
    <template #actions>
      <button
        v-if="profilesSection === 'profiles'"
        type="button"
        class="settings-btn-accent"
        @click="showCreateProfile = !showCreateProfile"
      >
        <Plus class="wk-w-16 wk-h-16" /> {{ '新建方案' }}
      </button>
    </template>

    <template #subnav>
      <HubSubnav v-model="profilesSection" :sections="profilesSubnavSections" />
    </template>

    <ProfilesDisplaySection v-show="profilesSection === 'profiles'" />
    <ProfilesBackupSection v-show="profilesSection === 'backup'" />
  </PageShell>
</template>

<script setup lang="ts">
import '@/styles/bundled/features/system/profiles/theme.css'
import './system-style-loader'
import { provide, toRef } from 'vue'
import { Plus } from '@lucide/vue'
import PageShell from '@/features/settings/shell/PageShell.vue'
import HubSubnav from '@/features/settings/shared/layout/HubSubnav.vue'
import ProfilesDisplaySection from './profiles/DisplaySection.vue'
import ProfilesBackupSection from './profiles/BackupSection.vue'
import { useProfilesPanel } from './profiles/index'
import { PROFILES_KEY } from './profiles/index'

const props = defineProps({ activeTab: { type: String, default: 'profiles' } })

const panel = useProfilesPanel(toRef(props, 'activeTab'))
provide(PROFILES_KEY, panel)

const { profilesSection, profilesSubnavSections, showCreateProfile } = panel
</script>
