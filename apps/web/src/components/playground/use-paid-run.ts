"use client";

import {
  ExecPodApiError,
  ExecPodClient,
  ExecPodSafetyError,
  isJobSettled,
  PERMIT2_ADDRESS,
} from "@execpod/sdk";
import { mockUsdgAbi } from "@execpod/shared/abi.generated";
import { parseUsdg } from "@execpod/shared/money";
import { type JobResponse } from "@execpod/shared/schemas/api";
import { useCallback, useEffect, useRef, useState } from "react";
import { erc20Abi, maxUint256, type Address, type Hex } from "viem";
import { toAccount } from "viem/accounts";
import {
  useAccount,
  useBytecode,
  usePublicClient,
  useReadContract,
  useWalletClient,
  useWriteContract,
} from "wagmi";
import { env } from "@/lib/env";
import { outputBytes } from "@/lib/output";
import { tokenKey } from "@/lib/sdk";

/** Section 19: the explicit states of the paid flow. "ready" means every precondition is met. */
export type Phase =
  | "disconnected"
  | "wrong_network"
  | "unsupported_wallet"
  | "needs_allowance"
  | "insufficient_usdg"
  | "ready"
  | "pending_signature"
  | "pending_tx"
  | "running"
  | "success"
  | "error";

export interface RunRequest {
  templateId: string;
  model: string;
  params: Record<string, unknown>;
  input: string;
  maxUsdg: string;
  maxSeconds: number;
}

/** The output file loads after the result is shown: an adapter is megabytes and must not hold it back. */
export type Output =
  { state: "loading" } | { state: "ready"; bytes: Uint8Array } | { state: "none" } | { state: "failed" };

/** Price when the run started, in base units, so editing the form meanwhile does not change the meter. */
export interface Rate {
  perSec: bigint;
  fee: bigint;
}

export type Flow =
  | { kind: "idle" }
  | { kind: "tx"; what: "approve" | "faucet"; hash?: Hex }
  | { kind: "signing" }
  | {
      kind: "running";
      jobId: Hex;
      job: JobResponse | null;
      queuedAt: number;
      runningAt: number | null;
      rate: Rate;
      maxUsdg: string;
    }
  | { kind: "success"; job: JobResponse; output: Output; signed: boolean; maxUsdg: string }
  | { kind: "error"; code: string; message: string; jobId?: Hex };

/**
 * EIP-7702 delegates whose accounts reject the plain signature Permit2 passes them (checked on chain with
 * isValidSignature). They want the hash wrapped first, which would make the wallet show an opaque hash instead
 * of the USDG cap, so these accounts are turned away before they approve or sign anything.
 */
const UNSUPPORTED_DELEGATES = [
  "0x69007702764179f14f51cdce752f4f775d74e139", // Alchemy sma-7702 1.0.0
];
export const SMART_ACCOUNT_MESSAGE =
  "This address is a smart account (EIP-7702), and its signatures do not work with Permit2 payments. Connect a regular wallet address that holds USDG.";

const POLL_MS = 2_000;
const MAX_WAIT_MS = 35 * 60_000;

export function usePaidRun(usdg: Address | null, maxUsdg: string) {
  const { address, isConnected, chainId } = useAccount();
  const pub = usePublicClient({ chainId: env.chainId });
  const { data: walletClient } = useWalletClient({ chainId: env.chainId });
  const { writeContractAsync } = useWriteContract();
  const [flow, setFlow] = useState<Flow>({ kind: "idle" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const wrongNetwork = isConnected && chainId !== env.chainId;
  const enabled = Boolean(address && usdg && !wrongNetwork);
  const allowance = useReadContract({
    address: usdg ?? undefined,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, PERMIT2_ADDRESS] : undefined,
    chainId: env.chainId,
    query: { enabled },
  });
  const balance = useReadContract({
    address: usdg ?? undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: env.chainId,
    query: { enabled },
  });

  const code = useBytecode({ address, chainId: env.chainId, query: { enabled } });
  const unsupportedWallet = UNSUPPORTED_DELEGATES.some(
    (d) => code.data?.toLowerCase() === `0xef0100${d.slice(2)}`,
  );

  let ceiling = 0n;
  try {
    ceiling = parseUsdg(maxUsdg);
  } catch {
    /* validated by the form */
  }
  const allowanceOk = allowance.data !== undefined && allowance.data >= ceiling && allowance.data > 0n;
  const balanceOk = balance.data !== undefined && balance.data >= ceiling;

  const phase: Phase =
    flow.kind === "tx"
      ? "pending_tx"
      : flow.kind === "signing"
        ? "pending_signature"
        : flow.kind === "running"
          ? "running"
          : flow.kind === "success"
            ? "success"
            : flow.kind === "error"
              ? "error"
              : !isConnected
                ? "disconnected"
                : wrongNetwork
                  ? "wrong_network"
                  : unsupportedWallet
                    ? "unsupported_wallet"
                    : allowance.data !== undefined && !allowanceOk
                      ? "needs_allowance"
                      : balance.data !== undefined && !balanceOk
                        ? "insufficient_usdg"
                        : "ready";

  const sendTx = useCallback(
    async (what: "approve" | "faucet") => {
      if (!usdg || !pub) return;
      setFlow({ kind: "tx", what });
      try {
        const hash =
          what === "approve"
            ? await writeContractAsync({
                address: usdg,
                abi: erc20Abi,
                functionName: "approve",
                args: [PERMIT2_ADDRESS, maxUint256],
                chainId: env.chainId,
              })
            : await writeContractAsync({
                address: usdg,
                abi: mockUsdgAbi,
                functionName: "faucet",
                chainId: env.chainId,
              });
        setFlow({ kind: "tx", what, hash });
        const rc = await pub.waitForTransactionReceipt({ hash });
        if (rc.status !== "success") throw new Error(`${what} transaction reverted`);
        await Promise.all([allowance.refetch(), balance.refetch()]);
        if (alive.current) setFlow({ kind: "idle" });
      } catch (e) {
        if (alive.current) setFlow(toError(e));
      }
    },
    [usdg, pub, writeContractAsync, allowance, balance],
  );

  const run = useCallback(
    async (r: RunRequest, rate: Rate) => {
      const { maxUsdg } = r;
      if (!address || !walletClient) return;
      // The connected wallet as a viem account: the SDK signs the x402 upto payload through it and
      // refuses anything above max_usdg, another asset or another network before asking the wallet.
      const account = toAccount({
        address,
        signMessage: ({ message }) => walletClient.signMessage({ account: address, message }),
        signTypedData: (td) =>
          walletClient.signTypedData({
            ...(td as Parameters<typeof walletClient.signTypedData>[0]),
            account: address,
          }),
        signTransaction: async () => {
          throw new Error("not used");
        },
      });
      const client = new ExecPodClient({
        apiBaseUrl: env.apiBaseUrl,
        chainId: env.chainId,
        rpcUrl: env.rpcUrl,
        account,
      });
      let jobId: Hex | undefined;
      try {
        setFlow({ kind: "signing" });
        const created = await client.run({ ...r, onAuthorize: () => setFlow({ kind: "signing" }) });
        jobId = created.job_id as Hex;
        try {
          sessionStorage.setItem(tokenKey(jobId), created.access_token);
        } catch {
          /* storage disabled */
        }
        const queuedAt = Date.now();
        // Timed here, not from started_at: the API only learns that from the worker when the job ends.
        let runningAt: number | null = null;
        setFlow({ kind: "running", jobId, job: null, queuedAt, runningAt, rate, maxUsdg });
        for (;;) {
          if (!alive.current) return;
          const job = await client.getJob(jobId, { accessToken: created.access_token });
          if (!alive.current) return;
          if (isJobSettled(job) && job.receipt_status !== "pending") {
            const show = (output: Output) => setFlow({ kind: "success", job, output, signed: true, maxUsdg });
            void balance.refetch();
            if (job.status === "failed") return show({ state: "none" });
            show({ state: "loading" });
            const output = await outputBytes(job).then(
              (bytes): Output => (bytes ? { state: "ready", bytes } : { state: "none" }),
              (): Output => ({ state: "failed" }),
            );
            // Unless the user has moved on to another run meanwhile.
            if (alive.current)
              setFlow((f) =>
                f.kind === "success" && f.job.job_id === job.job_id
                  ? { kind: "success", job, output, signed: true, maxUsdg }
                  : f,
              );
            return;
          }
          if (job.status !== "queued") runningAt ??= Date.now();
          setFlow({ kind: "running", jobId, job, queuedAt, runningAt, rate, maxUsdg });
          if (Date.now() - queuedAt > MAX_WAIT_MS)
            throw new Error("Still running after 35 min; check the receipt page later.");
          await new Promise((res) => setTimeout(res, POLL_MS));
        }
      } catch (e) {
        if (alive.current) setFlow({ ...toError(e), ...(jobId ? { jobId } : {}) });
        if (e instanceof ExecPodApiError && e.code === "PERMIT2_ALLOWANCE_REQUIRED") void allowance.refetch();
      }
    },
    [address, walletClient, allowance, balance],
  );

  return {
    phase,
    flow,
    address,
    allowance: allowance.data,
    balance: balance.data,
    approve: () => sendTx("approve"),
    faucet: () => sendTx("faucet"),
    run,
    /** The RPC read of allowance or balance failed: the run may still work, but say we could not check. */
    readError: enabled && (allowance.isError || balance.isError),
    reset: () => setFlow({ kind: "idle" }),
  };
}

function toError(e: unknown): Extract<Flow, { kind: "error" }> {
  if (e instanceof ExecPodApiError && e.message.includes("invalid_permit2_signature"))
    return {
      kind: "error",
      code: e.code,
      message:
        "The wallet's signature was not accepted, so nothing was charged. This happens with some smart accounts. Try a regular wallet address.",
    };
  if (e instanceof ExecPodApiError || e instanceof ExecPodSafetyError)
    return { kind: "error", code: e.code, message: e.message };
  const msg = e instanceof Error ? e.message : String(e);
  // Wallet rejections are common and not errors of ours.
  if (/user (rejected|denied)|rejected the request/i.test(msg))
    return {
      kind: "error",
      code: "USER_REJECTED",
      message: "You rejected the request in your wallet. Nothing was signed or charged.",
    };
  return { kind: "error", code: "ERROR", message: msg.split("\n")[0]!.slice(0, 300) };
}
