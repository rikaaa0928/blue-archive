<template>
  <audio ref="audio" controls preload="none" :src="src" :aria-label="label" @play="applyGain" />
</template>

<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import { setMediaVoiceGain, releaseMediaVoiceGain } from "../../../../../../lib/ba-story-player/lib/voiceGain";
const props = defineProps<{ src: string; gainDb?: number; label?: string }>();
const audio = ref<HTMLAudioElement>();
function applyGain() { if (audio.value) setMediaVoiceGain(audio.value, props.gainDb); }
watch(() => props.gainDb, () => { if (audio.value && !audio.value.paused) applyGain(); });
onBeforeUnmount(() => { if (audio.value) releaseMediaVoiceGain(audio.value); });
</script>
