<template>
  <ImageNode v-bind="$attrs" :node="displayNode" />
</template>

<script setup lang="ts">
import { ImageNode, type ImageNodeProps } from "markstream-vue";
import { computed, inject } from "vue";
import { aiSessionMarkdownImageSrcKey } from "./markdown-runtime-image";

defineOptions({ inheritAttrs: false });

const props = defineProps<Pick<ImageNodeProps, "node">>();
const resolveImageSrc = inject(aiSessionMarkdownImageSrcKey, undefined);
const displayNode = computed(() => {
  const src = resolveImageSrc?.(props.node.src);
  return src && src !== props.node.src ? { ...props.node, src } : props.node;
});
</script>
