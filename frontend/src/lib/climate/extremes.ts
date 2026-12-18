// Momentary in-game temperature extremes vs. the exported *seasonal*
// rasters.
//
// The temperature rasters store the coldest / warmest seasonal value
// (mid-winter / mid-summer daily mean). Crops are damaged by the
// *momentary* temperature, which the game derives in
// `ModTemperature.updateTemperature` (VSSurvivalMod) as:
//
//   temp = seasonal + (daily - 0.5) * swing + yearlyNoise * 3 + dailyNoise
//   swing = 18 - 13 * rainfall          (rainfall = the location's 0..1 value)
//   daily = 0 at 04:00 … 1 at 16:00
//
// So the coldest night (04:00) sits `swing / 2` below the seasonal min and
// the hottest day (16:00) `swing / 2` above the seasonal max: 9 °C in a
// desert, 2.5 °C in the wettest areas. The noise terms are world-wide and
// time-varying (unpredictable from a map), so a fixed safety margin covers
// the typical weather swing on top of the deterministic part.

/** Extra °C allowed for the game's random weather noise. */
export const WEATHER_NOISE_MARGIN_C = 2;

/** Half the game's day/night swing: how far 04:00 sits below (and 16:00
 *  above) the daily mean at a location with this 0..1 rainfall. */
export function diurnalHalfSwingC(rainfall: number): number {
    const r = rainfall < 0 ? 0 : rainfall > 1 ? 1 : rainfall;
    return (18 - 13 * r) / 2;
}

/** How far the estimated extremes sit beyond the seasonal min/max (°C). */
export function extremeOffsetC(rainfall: number): number {
    return diurnalHalfSwingC(rainfall) + WEATHER_NOISE_MARGIN_C;
}

/** Smallest / largest possible offset, for UI copy. */
export const EXTREME_OFFSET_RANGE_C = {
    min: extremeOffsetC(1),
    max: extremeOffsetC(0),
} as const;

/** Estimated coldest momentary temperature (°C) from a seasonal min. */
export function coldestNight(seasonalMinC: number, rainfall: number): number {
    return seasonalMinC - extremeOffsetC(rainfall);
}

/** Estimated hottest momentary temperature (°C) from a seasonal max. */
export function hottestDay(seasonalMaxC: number, rainfall: number): number {
    return seasonalMaxC + extremeOffsetC(rainfall);
}
