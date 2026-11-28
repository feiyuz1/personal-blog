import { isIP } from "node:net";
import { open, type CityResponse, type Reader } from "maxmind";
import { userAgent, type NextRequest } from "next/server";

type VisitMetadataInput = {
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
};

const HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const CAMPAIGN_PATTERN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+-]*$/u;

const BROWSER_FAMILIES = [
  [/\bedge\b/i, "Edge"],
  [/\bwechat\b/i, "WeChat"],
  [/\bsamsung\b/i, "Samsung Internet"],
  [/\bopera\b/i, "Opera"],
  [/\bfirefox\b/i, "Firefox"],
  [/\bwebview\b/i, "WebView"],
  [/\b(?:chrome|chromium)\b/i, "Chrome"],
  [/\bsafari\b/i, "Safari"],
  [/^ie$/i, "Internet Explorer"],
] as const;

const OS_FAMILIES = [
  [/^windows\b/i, "Windows"],
  [/^android\b/i, "Android"],
  [/^(?:ios|ipados)$/i, "iOS"],
  [/^mac(?:\s+)?os\b/i, "macOS"],
  [/^(?:chromium|chrome) os\b/i, "Chrome OS"],
  [/^(?:linux|ubuntu|debian|fedora|mint|arch|suse)\b/i, "Linux"],
] as const;

const UNKNOWN_LOCATION = { country: null, region: null };
let cityDatabase:
  | { path: string; reader: Promise<Reader<CityResponse> | null> }
  | undefined;

function httpHostname(value: string | null | undefined) {
  if (!value || !/^https?:\/\//i.test(value)) return null;

  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function getReferrerHost(request: NextRequest, referrer?: string) {
  const hostname = httpHostname(referrer);
  if (
    !hostname ||
    hostname.length > 253 ||
    !HOST_PATTERN.test(hostname) ||
    isIP(hostname)
  ) {
    return null;
  }

  const aliases = process.env.APP_ORIGIN?.split(",") ?? [];
  const siteOrigins = [request.headers.get("origin"), ...aliases];
  const internal = siteOrigins.some(
    (origin) => httpHostname(origin?.trim()) === hostname,
  );
  return internal ? null : hostname;
}

function campaignLabel(value?: string) {
  const label = value?.trim();
  return label &&
    label.length <= 100 &&
    CAMPAIGN_PATTERN.test(label) &&
    !isIP(label)
    ? label
    : null;
}

function family(
  value: string | undefined,
  families: ReadonlyArray<readonly [RegExp, string]>,
) {
  if (!value) return null;
  return families.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

function getDeviceType(
  type: string | undefined,
  isBot: boolean,
  browser: string | null,
  os: string | null,
) {
  if (isBot) return "bot";
  if (type === "mobile" || type === "tablet") return type;
  if (type) return "other";
  return browser || os ? "desktop" : "unknown";
}

function getCityReader(path: string) {
  if (cityDatabase?.path !== path) {
    // Share the first open across concurrent visits and avoid retrying a bad file on every visit.
    cityDatabase = { path, reader: open<CityResponse>(path).catch(() => null) };
  }
  return cityDatabase.reader;
}

async function getVisitLocation(request: NextRequest) {
  const database = process.env.ANALYTICS_GEOIP_DATABASE?.trim();
  const trustProxy = process.env.ANALYTICS_TRUST_PROXY_HEADERS === "true";
  if (!database || !trustProxy) return UNKNOWN_LOCATION;

  // The reverse proxy must overwrite X-Real-IP with the client connection address.
  const address = request.headers.get("x-real-ip")?.trim();
  if (!address || address.includes("%") || !isIP(address)) {
    return UNKNOWN_LOCATION;
  }

  try {
    const reader = await getCityReader(database);
    const location = reader?.get(address);
    const country = location?.country?.iso_code;
    const subdivision = location?.subdivisions?.[0];
    const region = subdivision?.names?.["zh-CN"] ?? subdivision?.names?.en;

    return {
      country: country && /^[A-Z]{2}$/.test(country) ? country : null,
      region: region?.trim().slice(0, 100) || null,
    };
  } catch {
    return UNKNOWN_LOCATION;
  }
}

export async function getVisitMetadata(
  request: NextRequest,
  input: VisitMetadataInput,
) {
  const { browser, device, isBot, os } = userAgent(request);
  const browserFamily = family(browser.name, BROWSER_FAMILIES);
  const osFamily = family(os.name, OS_FAMILIES);

  return {
    referrerHost: getReferrerHost(request, input.referrer),
    utmSource: campaignLabel(input.utmSource),
    utmMedium: campaignLabel(input.utmMedium),
    utmCampaign: campaignLabel(input.utmCampaign),
    device: getDeviceType(device.type, isBot, browserFamily, osFamily),
    browser: browserFamily,
    os: osFamily,
    ...(await getVisitLocation(request)),
  };
}
