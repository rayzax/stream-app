/**
 * Curated line-up for the "Guide" view — a traditional cable-guide-style
 * list of major networks, instead of the full "All TV" catalog (12k+
 * channels across every affiliate market). Verified against this
 * provider's real channel names.
 *
 * Local broadcast picks are the Denver, CO market (matched by FCC call
 * sign, which is far more stable across catalog refreshes than the
 * decorative text around it — e.g. "TV: DENVER, CO KCNC CBS 4 A3 HD
 * (D11) DENVER ᶜᶦᵗʸ ᴿᴬᵂ"). Channel numbers for locals match their real
 * Denver over-the-air numbers; cable networks get a grouped 100s/200s/
 * 300s/400s block (sports/news/entertainment/kids) like a real guide.
 */
export interface GuideSlot {
  num: number;
  network: string;
  pattern: RegExp;
}

export const GUIDE_CHANNELS: GuideSlot[] = [
  // Denver, CO local broadcast (by call sign)
  { num: 2, network: 'CW (KWGN)', pattern: /\bKWGN\b/i },
  { num: 4, network: 'CBS (KCNC)', pattern: /\bKCNC\b/i },
  { num: 6, network: 'PBS (KRMA)', pattern: /\bKRMA\b/i },
  { num: 7, network: 'ABC (KMGH)', pattern: /\bKMGH\b/i },
  { num: 9, network: 'NBC (KUSA)', pattern: /\bKUSA\b/i },
  { num: 20, network: 'MyNetworkTV (KTVD)', pattern: /\bKTVD\b/i },
  { num: 31, network: 'FOX (KDVR)', pattern: /\bKDVR\b/i },

  // Sports
  { num: 100, network: 'ESPN', pattern: /^ESPN\s*HD$/i },
  { num: 101, network: 'ESPN2', pattern: /^ESPN\s*2\s*HD$/i },
  { num: 102, network: 'ESPNU', pattern: /^ESPN\s*U\s*HD$/i },
  { num: 103, network: 'FOX Sports 1', pattern: /^FOX SPORTS 1\s*HD$/i },
  { num: 104, network: 'NFL Network', pattern: /^NFL NETWORK\s*HD$/i },
  { num: 105, network: 'Golf Channel', pattern: /^GOLF CHANNEL\s*HD$/i },
  { num: 106, network: 'Altitude Sports', pattern: /^ALTITUDE SPORTS\s*HD$/i },
  { num: 107, network: 'AT&T SportsNet Rocky Mountain', pattern: /^AT&T SPORTSNET ROCKY MOUNTAIN\s*HD$/i },
  { num: 108, network: 'CBS Sports Network', pattern: /^CBS SPORTS NETWORK\s*HD$/i },

  // News
  { num: 200, network: 'CNN', pattern: /^CNN\s*HD$/i },
  { num: 201, network: 'FOX News', pattern: /^FOX NEWS\s*HD$/i },
  { num: 202, network: 'MSNBC', pattern: /^MSNBC\s*HD$/i },
  { num: 203, network: 'CNBC', pattern: /^CNBC\s*HD$/i },
  { num: 204, network: 'The Weather Channel', pattern: /^THE WEATHER CHANNEL\s*HD$/i },

  // Entertainment
  { num: 300, network: 'USA Network', pattern: /^USA NETWORK\s*HD$/i },
  { num: 301, network: 'TNT', pattern: /^TNT\s*HD$/i },
  { num: 302, network: 'TBS', pattern: /^TBS\s*HD$/i },
  { num: 303, network: 'FX', pattern: /^FX\s*HD$/i },
  { num: 304, network: 'AMC', pattern: /^AMC\s*HD$/i },
  { num: 305, network: 'Comedy Central', pattern: /^COMEDY CENTRAL\s*HD$/i },
  { num: 306, network: 'Bravo', pattern: /^BRAVO\s*HD$/i },
  { num: 307, network: 'A&E', pattern: /^A&E\s*HD$/i },
  { num: 308, network: 'History', pattern: /^HISTORY\s*HD$/i },
  { num: 309, network: 'Discovery', pattern: /^DISCOVERY\s*HD$/i },
  { num: 310, network: 'HGTV', pattern: /^HGTV\s*HD$/i },
  { num: 311, network: 'Food Network', pattern: /^FOOD NETWORK\s*HD$/i },
  { num: 312, network: 'TLC', pattern: /^TLC\s*HD$/i },
  { num: 313, network: 'Hallmark', pattern: /^HALLMARK\s*HD$/i },

  // Kids
  { num: 400, network: 'Disney Channel', pattern: /^DISNEY CHANNEL\s*HD$/i },
  { num: 401, network: 'Nickelodeon', pattern: /^NICKELODEON\s*HD$/i },
  { num: 402, network: 'Cartoon Network', pattern: /^CARTOON NETWORK\s*HD$/i },
  { num: 403, network: 'Disney Jr', pattern: /^DISNEY JR\s*HD$/i },
];
