import { defineComponent, h, KeepAlive, type PropType } from "vue";

export default defineComponent({
  name: "FileManagerTabCache",
  props: {
    workspaceKeys: { type: Array as PropType<string[]>, required: true },
    activeKey: String,
  },
  setup(props, { slots }) {
    return () => {
      const activeKey = props.activeKey;
      const workspaces = props.workspaceKeys.map((key) =>
        h(KeepAlive, { key }, () => key === activeKey ? slots.default?.() : null),
      );
      return [activeKey && props.workspaceKeys.includes(activeKey) ? null : slots.default?.(), ...workspaces];
    };
  },
});
