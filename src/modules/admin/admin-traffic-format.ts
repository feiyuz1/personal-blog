export const trafficNumber = new Intl.NumberFormat("zh-CN");
export const trafficDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

const countryNames = new Intl.DisplayNames("zh-CN", { type: "region" });
const deviceNames: Record<string, string> = {
  desktop: "桌面端",
  mobile: "手机",
  tablet: "平板",
  bot: "机器人",
  other: "其他设备",
  unknown: "未知设备",
};

export function trafficCountry(code: string | null) {
  return code && /^[A-Z]{2}$/i.test(code) ? countryNames.of(code) : undefined;
}

export function trafficDevice(device: string) {
  return Object.hasOwn(deviceNames, device) ? deviceNames[device] : device;
}

export function trafficIdentity(visitor: {
  id: string;
  username: string | null;
}) {
  if (visitor.id.startsWith("github:")) {
    return { name: visitor.username ?? visitor.id, kind: "GitHub 登录" };
  }
  if (visitor.id.startsWith("account:")) {
    return { name: visitor.username ?? visitor.id, kind: "后台账号" };
  }
  return { name: `访客 ${visitor.id.slice(0, 8)}`, kind: "匿名" };
}

export function trafficDuration(seconds: number | null) {
  if (!seconds) return "—";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (!minutes) return `${seconds} 秒`;
  return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分钟`;
}
