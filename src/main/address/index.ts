import logger from 'electron-log'
import axios from 'axios'
import { getMainLanguage } from '../i18n'
import {
  buildGeolocationUrl,
  normalizeGeolocationResponse,
  type GeolocationLanguage,
  type IpApiResponse
} from './geolocation'

export type { IpApiResponse } from './geolocation'

export const getIp = async (): Promise<IpApiResponse | null> => {
  try {
    // Country/region/city names appear in the footer weather and the System Info page, so the query language follows the UI language
    const lang: GeolocationLanguage = getMainLanguage() === 'en-US' ? 'en' : 'zh-CN'
    // HTTPS only (PRIV-03): the startup lookup must not expose the user's IP over plaintext HTTP.
    const response = await axios.get(buildGeolocationUrl(lang), {
      timeout: 3000
    })
    return normalizeGeolocationResponse(response.data)
  } catch (error) {
    // Offline machines are a normal case for this optional lookup: warn (not error) with a concise
    // reason. Passing the raw AxiosError serializes its entire request config into the log (tens of
    // KB on every start), which buries the startup diagnostics this line is supposed to help with.
    const name = error instanceof Error ? error.name : 'Error'
    const message = error instanceof Error ? error.message : String(error)
    logger.warn('IP geolocation lookup failed (offline is expected):', name, message)
    return null
  }
}
