// "Find a location" (multi-criteria site search) panel state for the TOPS map.
// Conditions, anchors and result settings persist across reloads (and can be
// shared via the `ss=` URL param); open / pick state is transient and never
// written (see `PERSIST_FIELD_BLACKLIST.siteSearch` in `rootPersistence.ts`).

import { createSlice, type Dispatch, type PayloadAction } from "@reduxjs/toolkit";
import { hydrateRoot } from "../rootActions";
import { setRoutePlannerOpen } from "./routePlanner";
import { setSailboatOpen } from "./sailboatRoute";
import {
    DEFAULT_SITE_SETTINGS,
    SITE_PRESETS,
    defaultCondition,
    normalizeAnchor,
    normalizeSettings,
    type SitePresetId,
} from "@/lib/site-search/defaults";
import { DEFAULT_CALIBRATION, normalizeCalibration, type SiteCalibration } from "@/lib/site-search/estimate";
import type {
    SiteAnchor,
    SiteCondition,
    SiteConditionKind,
    SiteSearchSettings,
    SiteSortKey,
} from "@/lib/site-search/types";

/** How the current conditions were set up (for usage analytics). */
export interface SiteSearchOrigin {
    /** Last preset applied (the user may have edited it since). */
    preset: SitePresetId | null;
    /** Loaded from a shared `ss=` link. */
    shared: boolean;
}

export interface SiteSearchState {
    isOpen: boolean;
    settings: SiteSearchSettings;
    origin: SiteSearchOrigin;
    autoRun: boolean;
    opacity: number;
    /** Next map click adds an anchor. */
    pickAnchor: boolean;
    calibration: SiteCalibration;
}

const NO_ORIGIN: SiteSearchOrigin = { preset: null, shared: false };

export const initialSiteSearchState: SiteSearchState = {
    isOpen: false,
    settings: DEFAULT_SITE_SETTINGS,
    origin: NO_ORIGIN,
    autoRun: false,
    opacity: 0.6,
    pickAnchor: false,
    calibration: DEFAULT_CALIBRATION,
};

function normalizeOrigin(raw: Partial<SiteSearchOrigin> | undefined): SiteSearchOrigin {
    const preset = SITE_PRESETS.find((p) => p.id === raw?.preset)?.id ?? null;
    return { preset, shared: raw?.shared === true };
}

export function normalizeSiteSearch(raw: Partial<SiteSearchState> | undefined): SiteSearchState {
    return {
        ...initialSiteSearchState,
        settings: normalizeSettings(raw?.settings),
        origin: normalizeOrigin(raw?.origin),
        autoRun: raw?.autoRun === true,
        opacity:
            typeof raw?.opacity === "number" && Number.isFinite(raw.opacity)
                ? Math.min(1, Math.max(0.1, raw.opacity))
                : initialSiteSearchState.opacity,
        calibration: normalizeCalibration(raw?.calibration),
    };
}

export const siteSearchSlice = createSlice({
    name: "siteSearch",
    initialState: initialSiteSearchState,
    reducers: {
        setOpen(state, action: PayloadAction<boolean>) {
            state.isOpen = action.payload;
            if (!action.payload) state.pickAnchor = false;
        },
        addCondition(state, action: PayloadAction<SiteConditionKind>) {
            state.settings.conditions.push(defaultCondition(action.payload));
        },
        updateCondition(state, action: PayloadAction<{ id: string; patch: Partial<SiteCondition> }>) {
            const i = state.settings.conditions.findIndex((c) => c.id === action.payload.id);
            if (i >= 0) {
                state.settings.conditions[i] = {
                    ...state.settings.conditions[i],
                    ...action.payload.patch,
                    id: state.settings.conditions[i].id,
                    kind: state.settings.conditions[i].kind,
                } as SiteCondition;
            }
        },
        removeCondition(state, action: PayloadAction<string>) {
            state.settings.conditions = state.settings.conditions.filter((c) => c.id !== action.payload);
        },
        clearConditions(state) {
            state.settings.conditions = [];
            state.origin = NO_ORIGIN;
        },
        applyPreset(state, action: PayloadAction<SitePresetId>) {
            const preset = SITE_PRESETS.find((p) => p.id === action.payload);
            if (!preset) return;
            const built = preset.build();
            state.settings = normalizeSettings({ ...state.settings, ...built, anchors: state.settings.anchors });
            state.origin = { preset: preset.id, shared: false };
        },
        addAnchors(state, action: PayloadAction<Array<Omit<SiteAnchor, "id"> & { id?: string }>>) {
            for (const raw of action.payload) {
                const a = normalizeAnchor(raw);
                if (a && state.settings.anchors.length < 50) state.settings.anchors.push(a);
            }
        },
        updateAnchor(state, action: PayloadAction<{ id: string; patch: Partial<Omit<SiteAnchor, "id">> }>) {
            const a = state.settings.anchors.find((x) => x.id === action.payload.id);
            if (a) Object.assign(a, action.payload.patch);
        },
        removeAnchor(state, action: PayloadAction<string>) {
            state.settings.anchors = state.settings.anchors.filter((a) => a.id !== action.payload);
        },
        clearAnchors(state) {
            state.settings.anchors = [];
        },
        setSort(state, action: PayloadAction<SiteSortKey>) {
            state.settings.sort = action.payload;
        },
        setMaxResults(state, action: PayloadAction<number>) {
            state.settings.maxResults = Math.max(1, Math.min(100, Math.round(action.payload) || 1));
        },
        setMinSpacing(state, action: PayloadAction<number>) {
            state.settings.minSpacing = Math.max(0, Math.min(20000, Math.round(action.payload) || 0));
        },
        /** Replace all settings with ones from a shared `ss=` link. */
        loadSettings(state, action: PayloadAction<SiteSearchSettings>) {
            state.settings = normalizeSettings(action.payload);
            state.origin = { preset: null, shared: true };
        },
        setAutoRun(state, action: PayloadAction<boolean>) {
            state.autoRun = action.payload;
        },
        setOpacity(state, action: PayloadAction<number>) {
            state.opacity = Math.min(1, Math.max(0.1, action.payload));
        },
        setPickAnchor(state, action: PayloadAction<boolean>) {
            state.pickAnchor = action.payload;
        },
        setCalibration(state, action: PayloadAction<SiteCalibration>) {
            state.calibration = action.payload;
        },
    },
    extraReducers: (builder) => {
        builder.addCase(hydrateRoot, (state, action) => {
            const next = action.payload.siteSearch as Partial<SiteSearchState> | undefined;
            return next ? { ...normalizeSiteSearch(next), isOpen: state.isOpen } : state;
        });
        // The route / sailboat planners share the right edge: opening one closes this panel.
        const closeOnOtherPanel = (state: SiteSearchState, action: PayloadAction<boolean>) => {
            if (action.payload) {
                state.isOpen = false;
                state.pickAnchor = false;
            }
        };
        builder.addCase(setRoutePlannerOpen, closeOnOtherPanel);
        builder.addCase(setSailboatOpen, closeOnOtherPanel);
    },
});

/** Open / close the panel, closing the other right-anchored planners when opening. */
export function openSiteSearchPanel(dispatch: Dispatch, next: boolean): void {
    if (next) {
        dispatch(setRoutePlannerOpen(false));
        dispatch(setSailboatOpen(false));
    }
    dispatch(siteSearchSlice.actions.setOpen(next));
}

export const {
    setOpen: setSiteSearchOpen,
    addCondition: addSiteCondition,
    updateCondition: updateSiteCondition,
    removeCondition: removeSiteCondition,
    clearConditions: clearSiteConditions,
    applyPreset: applySitePreset,
    addAnchors: addSiteAnchors,
    updateAnchor: updateSiteAnchor,
    removeAnchor: removeSiteAnchor,
    clearAnchors: clearSiteAnchors,
    setSort: setSiteSort,
    setMaxResults: setSiteMaxResults,
    setMinSpacing: setSiteMinSpacing,
    loadSettings: loadSiteSettings,
    setAutoRun: setSiteAutoRun,
    setOpacity: setSiteOpacity,
    setPickAnchor: setSitePickAnchor,
    setCalibration: setSiteCalibration,
} = siteSearchSlice.actions;
