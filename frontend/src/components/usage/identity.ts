/** How "distinct users" are counted on the Usage dashboard. */
export type UsageIdentity = "api_key" | "ip" | "fingerprint" | "merged";

export const IDENTITY_OPTIONS: { value: UsageIdentity; label: string; hint: string }[] = [
  { value: "api_key", label: "API key", hint: "Signed-in keys. Over-counts users who keep minting new keys." },
  { value: "ip", label: "IP", hint: "Hashed IPs. Over-counts IP changers, under-counts shared networks." },
  {
    value: "fingerprint",
    label: "Fingerprint",
    hint: "Unique browsers. Only consented visitors, since fingerprinting shipped.",
  },
  {
    value: "merged",
    label: "Merged",
    hint: "Keys merged via shared browser fingerprints — best estimate of real users.",
  },
];
