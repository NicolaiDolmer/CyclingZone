interface Device { name: string; udid: string }

/** Nyeste iOS på maskinen og den almindelige iPhone (ikke Pro, Plus eller Air), som de fleste har. */
export function pickPhone({ devices }: { devices: Record<string, Device[]> }): Device & { version: string } {
  const phones = Object.entries(devices).flatMap(([runtime, list]) => {
    const version = /SimRuntime\.iOS-(\d+)-(\d+)/.exec(runtime);
    return version ? list.flatMap(({ name, udid }) => {
      const model = /^iPhone (\d+)$/.exec(name);
      return model ? [{ name, udid, version: `${version[1]}.${version[2]}`, order: [Number(version[1]), Number(version[2]), Number(model[1])] }] : [];
    }) : [];
  });
  phones.sort((a, b) => b.order[0] - a.order[0] || b.order[1] - a.order[1] || b.order[2] - a.order[2]);
  if (!phones.length) throw new Error("Ingen simuleret iPhone på maskinen");
  const { name, udid, version } = phones[0];
  return { name, udid, version };
}
