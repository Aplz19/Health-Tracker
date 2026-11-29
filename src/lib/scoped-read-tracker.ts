export function createScopedReadTracker() {
  let activeKey: string | null = null;
  let newestRead = 0;

  return {
    activate(key: string | null) {
      activeKey = key;
      newestRead++;
    },
    isActive(key: string) {
      return activeKey === key;
    },
    startRead(key: string) {
      if (activeKey !== key) return null;
      const version = ++newestRead;
      return () => activeKey === key && version === newestRead;
    },
    afterMutation(key: string) {
      if (activeKey !== key) return false;
      newestRead++;
      return true;
    },
  };
}
