import type { Locale } from "@/lib/i18n";

const FALLBACK_CURRENCY = "INR";

export function normalizeCurrencyCode(code: string | null | undefined): string {
  const candidate = code?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{3}$/.test(candidate)) return FALLBACK_CURRENCY;
  try {
    new Intl.NumberFormat("en", { style: "currency", currency: candidate });
    return candidate;
  } catch {
    return FALLBACK_CURRENCY;
  }
}

export function currencySymbol(code: string): string {
  const normalized = normalizeCurrencyCode(code);
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: normalized })
    .formatToParts(0)
    .find((part) => part.type === "currency")?.value ?? normalized;
}

export function formatCurrencyAmount(
  amount: number | string,
  currencyCode = FALLBACK_CURRENCY,
  locale: Locale = "pt-BR",
): string {
  const num = typeof amount === "string" ? Number.parseFloat(amount) : amount;
  const currency = normalizeCurrencyCode(currencyCode);
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
    Number.isFinite(num) ? num : 0,
  );
}
