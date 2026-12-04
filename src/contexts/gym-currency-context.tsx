"use client";

import { createContext, useCallback, useContext } from "react";
import { useLocale as useIntlLocale } from "next-intl";
import type { Locale } from "@/lib/i18n";
import { currencySymbol, formatCurrencyAmount, normalizeCurrencyCode } from "@/lib/currency-format";

const GymCurrencyContext = createContext("INR");

export function GymCurrencyProvider({
  children,
  currencyCode,
}: {
  children: React.ReactNode;
  currencyCode: string;
}) {
  return (
    <GymCurrencyContext.Provider value={normalizeCurrencyCode(currencyCode)}>
      {children}
    </GymCurrencyContext.Provider>
  );
}

export function useGymCurrency() {
  const currencyCode = useContext(GymCurrencyContext);
  const locale = useIntlLocale() as Locale;
  const format = useCallback(
    (amount: number | string) => formatCurrencyAmount(amount, currencyCode, locale),
    [currencyCode, locale],
  );
  return { currencyCode, currencySymbol: currencySymbol(currencyCode), formatCurrency: format };
}

export function useGymCurrencyFormatter() {
  return useGymCurrency().formatCurrency;
}
