export type SpotifyUrlParseResult =
  | {
      ok: true;
      trackId: string;
      canonicalUrl: string;
    }
  | {
      ok: false;
      code:
        | 'empty'
        | 'invalid-url'
        | 'unsupported-protocol'
        | 'credentials-rejected'
        | 'nondefault-port'
        | 'shortened-link'
        | 'wrong-host'
        | 'unsupported-resource'
        | 'invalid-track-id';
      message: string;
    };

const TRACK_ID_REGEX = /^[A-Za-z0-9]{22}$/;
const INTL_SEGMENT_REGEX = /^intl-[a-z]{2}$/i;
const SHORTENED_HOSTS = new Set(['spotify.link', 'spoti.fi', 'spotify.app.link']);
const UNSUPPORTED_RESOURCE_TYPES = new Set([
  'album',
  'playlist',
  'episode',
  'show',
  'artist',
  'user',
  'collection',
  'concert',
]);

/**
 * Pure, client-side Spotify track link parser using the standard URL API.
 * Never navigates to or fetches the pasted URL.
 */
export function parseSpotifyTrackUrl(rawInput: string): SpotifyUrlParseResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'empty',
      message: 'Paste a full Spotify track link (for example, https://open.spotify.com/track/...).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'invalid-url',
      message:
        'That does not look like a valid URL. Paste a full HTTPS link starting with https://open.spotify.com/track/.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'unsupported-protocol',
      message: 'Only HTTPS links on open.spotify.com are accepted.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'credentials-rejected',
      message: 'Links containing embedded credentials are not allowed.',
    };
  }

  if (parsed.port !== '') {
    return {
      ok: false,
      code: 'nondefault-port',
      message: 'Links with a non-default port are not accepted.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (SHORTENED_HOSTS.has(host)) {
    return {
      ok: false,
      code: 'shortened-link',
      message:
        'Shortened Spotify links cannot be expanded offline. Please open it once in your browser or Spotify app and paste the full https://open.spotify.com/track/... link.',
    };
  }

  if (host !== 'open.spotify.com') {
    return {
      ok: false,
      code: 'wrong-host',
      message: 'Only links on the exact host open.spotify.com are supported.',
    };
  }

  // Normalize pathname: strip optional single trailing slash
  const normalizedPath = parsed.pathname.endsWith('/') && parsed.pathname.length > 1
    ? parsed.pathname.slice(0, -1)
    : parsed.pathname;

  const segments = normalizedPath.split('/').filter((s) => s.length > 0);

  let resourceType: string | undefined;
  let resourceId: string | undefined;

  if (segments.length === 2) {
    [resourceType, resourceId] = segments;
  } else if (segments.length === 3 && INTL_SEGMENT_REGEX.test(segments[0])) {
    [, resourceType, resourceId] = segments;
  } else if (segments.length >= 1 && UNSUPPORTED_RESOURCE_TYPES.has(segments[0].toLowerCase())) {
    resourceType = segments[0];
  } else if (
    segments.length >= 2 &&
    INTL_SEGMENT_REGEX.test(segments[0]) &&
    UNSUPPORTED_RESOURCE_TYPES.has(segments[1].toLowerCase())
  ) {
    resourceType = segments[1];
  }

  if (resourceType && resourceType.toLowerCase() !== 'track') {
    const kind = resourceType.toLowerCase();
    if (UNSUPPORTED_RESOURCE_TYPES.has(kind)) {
      return {
        ok: false,
        code: 'unsupported-resource',
        message: `That is a Spotify ${kind} link. Paste a single track link (/track/...) instead.`,
      };
    }
    return {
      ok: false,
      code: 'unsupported-resource',
      message: 'Only individual Spotify track links (/track/{id}) are supported.',
    };
  }

  if (!resourceType || !resourceId || !TRACK_ID_REGEX.test(resourceId)) {
    return {
      ok: false,
      code: 'invalid-track-id',
      message:
        'Expected a 22-character Spotify track ID in the path (/track/{id} or /intl-xx/track/{id}).',
    };
  }

  return {
    ok: true,
    trackId: resourceId,
    canonicalUrl: `https://open.spotify.com/track/${resourceId}`,
  };
}
