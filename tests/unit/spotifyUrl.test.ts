import { describe, expect, it } from 'vitest';
import { parseSpotifyTrackUrl } from '../../src/library/spotifyUrl';

const VALID_ID = '4cOdK2wGLETKBW3PvgPWqT';

describe('parseSpotifyTrackUrl', () => {
  it('accepts standard HTTPS open.spotify.com track URLs and ignores query/fragment', () => {
    const res = parseSpotifyTrackUrl(
      `https://open.spotify.com/track/${VALID_ID}?si=abc123def456#context`,
    );
    expect(res).toEqual({
      ok: true,
      trackId: VALID_ID,
      canonicalUrl: `https://open.spotify.com/track/${VALID_ID}`,
    });
  });

  it('accepts /intl-xx/track/{id} with optional trailing slash', () => {
    const res = parseSpotifyTrackUrl(`https://open.spotify.com/intl-ph/track/${VALID_ID}/?si=xyz`);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.trackId).toBe(VALID_ID);
    }
  });

  it('rejects HTTP, credentials, non-default ports, and lookalike hosts', () => {
    expect(parseSpotifyTrackUrl(`http://open.spotify.com/track/${VALID_ID}`).ok).toBe(false);
    expect(parseSpotifyTrackUrl(`https://user:pass@open.spotify.com/track/${VALID_ID}`).ok).toBe(false);
    expect(parseSpotifyTrackUrl(`https://open.spotify.com:8443/track/${VALID_ID}`).ok).toBe(false);
    expect(parseSpotifyTrackUrl(`https://open.spotify.com.evil.com/track/${VALID_ID}`).ok).toBe(false);
    expect(parseSpotifyTrackUrl(`https://play.spotify.com/track/${VALID_ID}`).ok).toBe(false);
  });

  it('rejects albums, playlists, episodes, and shortened links with helpful messages', () => {
    const album = parseSpotifyTrackUrl(`https://open.spotify.com/album/${VALID_ID}`);
    expect(album.ok).toBe(false);
    if (!album.ok) {
      expect(album.code).toBe('unsupported-resource');
      expect(album.message).toMatch(/album/i);
    }

    const playlist = parseSpotifyTrackUrl(`https://open.spotify.com/playlist/${VALID_ID}`);
    expect(playlist.ok).toBe(false);
    if (!playlist.ok) expect(playlist.code).toBe('unsupported-resource');

    const episode = parseSpotifyTrackUrl(`https://open.spotify.com/episode/${VALID_ID}`);
    expect(episode.ok).toBe(false);
    if (!episode.ok) expect(episode.code).toBe('unsupported-resource');

    const shortened = parseSpotifyTrackUrl('https://spotify.link/abc12345');
    expect(shortened.ok).toBe(false);
    if (!shortened.ok) {
      expect(shortened.code).toBe('shortened-link');
      expect(shortened.message).toMatch(/full/i);
    }
  });

  it('rejects invalid track IDs', () => {
    expect(parseSpotifyTrackUrl('https://open.spotify.com/track/short123').ok).toBe(false);
    expect(parseSpotifyTrackUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPW_!').ok).toBe(false);
  });
});
