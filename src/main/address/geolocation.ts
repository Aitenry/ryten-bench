/**
 * IP geolocation endpoint contract (privacy hardening, PRIV-03).
 *
 * The lookup used to call `ip-api.com` over **plain HTTP** at startup. The free ip-api endpoint does
 * not offer TLS ("SSL is not available for this free API"), so the endpoint moved to ipwho.is, whose
 * free endpoint supports HTTPS and the same kind of data. The request is TLS-only from now on; the
 * `lang` parameter keeps the localized place names the weather footer/System Info page display.
 *
 * This module is deliberately dependency-free (no electron / i18n) so the endpoint and the response
 * mapping can be asserted offline without touching the network.
 */

/** Geolocation base URL — must stay HTTPS (the startup lookup exposes the user's IP to the service). */
export const GEOLOCATION_ENDPOINT = 'https://ipwho.is/'

/** Query languages the endpoint supports and the app uses (UI language → service language). */
export type GeolocationLanguage = 'en' | 'zh-CN'

/** Build the startup geolocation request URL (HTTPS only). */
export function buildGeolocationUrl(language: GeolocationLanguage): string {
  return `${GEOLOCATION_ENDPOINT}?lang=${encodeURIComponent(language)}`
}

/**
 * Geolocation answer in the shape the app persists (`settings.ip`) and its consumers read.
 *
 * The field names are the historical ip-api names (`lat`/`lon`/`regionName`); only those are read by
 * `weather.ts` and `tools/harness/weather.ts`, so the ipwho.is payload is normalized into them here
 * instead of changing every consumer.
 */
export interface IpApiResponse {
  status: string
  country: string
  countryCode: string
  region: string
  regionName: string
  city: string
  zip: string
  lat: number
  lon: number
  timezone: string
  isp: string
  org: string
  as: string
  query: string
}

/** Minimal shape of the ipwho.is JSON payload (unknown fields are ignored). */
interface IpWhoIsResponse {
  ip?: unknown
  success?: unknown
  country?: unknown
  country_code?: unknown
  region?: unknown
  region_code?: unknown
  city?: unknown
  postal?: unknown
  latitude?: unknown
  longitude?: unknown
  timezone?: { id?: unknown } | null
  connection?: { asn?: unknown; org?: unknown; isp?: unknown } | null
}

/** Read a string field only when it is actually a string (external JSON is untrusted). */
function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Read a finite numeric coordinate, tolerating numeric strings. */
function asCoordinate(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return Number.NaN
}

/**
 * Normalize an ipwho.is response into {@link IpApiResponse}.
 *
 * Returns null when the service reported failure or the payload carries no usable coordinates, so a
 * transient rate-limit/error answer is never persisted as `settings.ip`.
 */
export function normalizeGeolocationResponse(payload: unknown): IpApiResponse | null {
  if (!payload || typeof payload !== 'object') return null
  const data = payload as IpWhoIsResponse
  if (data.success === false) return null
  const lat = asCoordinate(data.latitude)
  const lon = asCoordinate(data.longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const timezoneId =
    data.timezone && typeof data.timezone === 'object' ? data.timezone.id : undefined
  const connection =
    data.connection && typeof data.connection === 'object' ? data.connection : undefined
  return {
    status: data.success === true ? 'success' : 'fail',
    country: asString(data.country),
    countryCode: asString(data.country_code),
    region: asString(data.region_code),
    regionName: asString(data.region),
    city: asString(data.city),
    zip: asString(data.postal),
    lat,
    lon,
    timezone: asString(timezoneId),
    isp: asString(connection?.isp),
    org: asString(connection?.org),
    as: connection?.asn === undefined ? '' : String(connection.asn),
    query: asString(data.ip)
  }
}
