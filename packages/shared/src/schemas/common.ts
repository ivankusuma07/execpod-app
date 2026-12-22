import { z } from "zod";
import { isUsdgString } from "../money.js";

export const hexSchema = z.string().regex(/^0x[0-9a-fA-F]*$/, "expected 0x-prefixed hex");
export const bytes32Schema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected bytes32 hex");
export const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected address");
export const usdgStringSchema = z
  .string()
  .refine(isUsdgString, "expected a decimal USDG amount (≤ 6 decimals)");
export const baseUnitsSchema = z.string().regex(/^\d+$/);
export const isoDateSchema = z.iso.datetime({ offset: true });
