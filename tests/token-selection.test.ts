import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isAmountAboveUsableBalance } from "../packages/fast-bridge-app/src/components/nexus/balance-utils";
import type { UserAsset } from "../packages/fast-bridge-app/src/components/nexus/nexus-provider";
import {
  getCachedReceiveTokenMatch,
  parseRawReceiveTokens,
} from "../packages/fast-bridge-app/src/components/nexus-one/components/receive-asset-selector";
import {
  deriveTokenOptions,
  type SwapTokenOption,
  sortTokensWithBalancesFirst,
  tokenHasBalance,
} from "../packages/fast-bridge-app/src/components/nexus-one/components/swap-asset-selector";
import { SwapIdleForm } from "../packages/fast-bridge-app/src/components/nexus-one/components/swap-idle-form";
import {
  isSameTokenOption,
  removeTokenFromSources,
  retainTokenSelection,
  reverseTokenSelection,
} from "../packages/fast-bridge-app/src/components/nexus-one/token-selection";
import {
  ARC_CHAIN_ID,
  isExcludedTokenAddress,
  ZERO_ADDRESS,
} from "../packages/fast-bridge-app/src/components/nexus-one/utils/arc-tokens";
import { mergeRelayTokensIntoLifi } from "../packages/fast-bridge-app/src/components/nexus-one/utils/relay-tokens";

const source: SwapTokenOption = {
  chainId: 1,
  symbol: "ETH",
  name: "Ether",
  contractAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  decimals: 18,
  balance: "0.0233",
  totalBalance: "0.0251",
  balanceInFiat: "$58.25",
  totalBalanceInFiat: "$62.75",
  userAmount: "0.01",
  userAmountMode: "usd",
  userAmountUsd: "25",
  selectedPct: 50,
};
const destination: SwapTokenOption = {
  ...source,
  chainId: 8453,
  userAmount: "0.009",
};

test("Done preserves single-mode token identities while clearing every amount and percentage", () => {
  const selection = { fromTokens: [source], toToken: destination };
  const original = structuredClone(selection);
  const next = retainTokenSelection(selection, false);
  for (const [token, previous] of [
    [next.fromTokens[0], source],
    [next.toToken, destination],
  ]) {
    assert.ok(token);
    assert.equal(token.chainId, previous?.chainId);
    assert.equal(token.contractAddress, previous?.contractAddress);
    assert.equal(token.balance, previous?.balance);
    assert.equal(token.totalBalance, previous?.totalBalance);
    assert.equal(token.userAmount, "");
    assert.equal(token.userAmountUsd, undefined);
    assert.equal(token.userAmountMode, "token");
    assert.equal(token.selectedPct, null);
  }
  assert.deepEqual(selection, original);
});

test("Done in multi mode clears all sources and keeps only the destination selection", () => {
  const next = retainTokenSelection(
    { fromTokens: [source, destination], toToken: destination },
    true
  );
  assert.deepEqual(next.fromTokens, []);
  assert.equal(next.toToken?.chainId, destination.chainId);
  assert.equal(next.toToken?.userAmount, "");
});

test("retained unified selections also clear their underlying source amounts", () => {
  const next = retainTokenSelection(
    {
      fromTokens: [{ ...source, isUnified: true, sourceTokens: [source] }],
      toToken: destination,
    },
    false
  );
  assert.equal(next.fromTokens[0].sourceTokens?.[0].userAmount, "");
  assert.equal(next.fromTokens[0].sourceTokens?.[0].selectedPct, null);
});

test("direction reversal retains the source input and unit while clearing stale quote values", () => {
  const reversed = reverseTokenSelection({
    fromTokens: [source],
    toToken: destination,
  });
  assert.ok(reversed);
  assert.equal(reversed.fromTokens[0].chainId, destination.chainId);
  assert.equal(reversed.toToken?.chainId, source.chainId);
  assert.equal(reversed.fromTokens[0].userAmount, source.userAmount);
  assert.equal(reversed.fromTokens[0].userAmountMode, "usd");
  assert.equal(reversed.fromTokens[0].userAmountUsd, undefined);
  assert.equal(reversed.fromTokens[0].selectedPct, null);
  assert.equal(reversed.toToken?.userAmount, "");
  assert.equal(reversed.toToken?.selectedPct, null);
  assert.equal(source.userAmount, "0.01");
});

test("reversing twice retains the literal source amount without restoring a percentage or quote", () => {
  const enteredSource = {
    ...source,
    userAmount: "0.0100",
    userAmountMode: "token" as const,
  };
  const first = reverseTokenSelection({
    fromTokens: [enteredSource],
    toToken: destination,
  });
  assert.ok(first);
  const second = reverseTokenSelection(first);
  assert.ok(second);
  assert.equal(second.fromTokens[0].chainId, source.chainId);
  assert.equal(second.fromTokens[0].userAmount, "0.0100");
  assert.equal(second.fromTokens[0].userAmountMode, "token");
  assert.equal(second.fromTokens[0].selectedPct, null);
  assert.equal(second.fromTokens[0].userAmountUsd, undefined);
});

test("reversal preserves an amount above the new usable balance for normal validation", () => {
  const reversed = reverseTokenSelection({
    fromTokens: [{ ...source, userAmount: "0.02", userAmountMode: "token" }],
    toToken: { ...destination, balance: "0.01", totalBalance: "0.03" },
  });
  assert.ok(reversed);
  const nextSource = reversed.fromTokens[0];
  assert.equal(nextSource.userAmount, "0.02");
  assert.equal(
    isAmountAboveUsableBalance(nextSource, nextSource.userAmount ?? ""),
    true
  );
});

test("reversal with an empty source input does not reuse a destination amount", () => {
  const reversed = reverseTokenSelection({
    fromTokens: [{ ...source, userAmount: "" }],
    toToken: destination,
  });
  assert.ok(reversed);
  assert.equal(reversed.fromTokens[0].userAmount, "");
  assert.equal(reversed.toToken?.userAmount, "");
});

test("direction reversal works with only 1 asset selected on either side", () => {
  // Only source selected -> moves to destination
  const reversedFromSource = reverseTokenSelection({
    fromTokens: [source],
    toToken: undefined,
  });
  assert.ok(reversedFromSource);
  assert.equal(reversedFromSource.fromTokens.length, 0);
  assert.equal(reversedFromSource.toToken?.chainId, source.chainId);
  assert.equal(reversedFromSource.toToken?.userAmount, "");

  // Only destination selected -> moves to source
  const reversedFromDest = reverseTokenSelection({
    fromTokens: [],
    toToken: destination,
  });
  assert.ok(reversedFromDest);
  assert.equal(reversedFromDest.fromTokens.length, 1);
  assert.equal(reversedFromDest.fromTokens[0].chainId, destination.chainId);
  assert.equal(reversedFromDest.fromTokens[0].userAmount, "");
  assert.equal(reversedFromDest.toToken, undefined);
});

test("empty, multi-source and unified routes cannot be reversed", () => {
  for (const selection of [
    { fromTokens: [] },
    { fromTokens: [source, destination], toToken: destination },
    { fromTokens: [{ ...source, isUnified: true }], toToken: destination },
    { fromTokens: [{ ...source, isUnified: true }] },
    { fromTokens: [], toToken: { ...destination, isUnified: true } },
    { fromTokens: [{ ...source, chainId: undefined as any }] },
    { fromTokens: [], toToken: { ...destination, chainId: undefined as any } },
  ]) {
    assert.equal(reverseTokenSelection(selection), undefined);
  }
});

test("the form exposes an accessible direction button only in single mode", () => {
  const props = {
    amount: "",
    fromTokens: [],
    swapType: "exactIn" as const,
    totalBalance: "0",
    usdValue: "0",
    onAmountChange: () => undefined,
    onOpenDestPicker: () => undefined,
    onOpenSourcePicker: () => undefined,
    onReverseTokens: () => undefined,
  };
  const single = renderToStaticMarkup(createElement(SwapIdleForm, props));
  const multi = renderToStaticMarkup(
    createElement(SwapIdleForm, { ...props, isMultiAssetMode: true })
  );
  assert.ok(single.includes('aria-label="Swap source and destination tokens"'));
  assert.ok(single.includes('disabled=""'));
  assert.ok(!multi.includes('aria-label="Swap source and destination tokens"'));
});

test("single-mode shortfalls offer actions that keep the swap single-source", () => {
  const markup = renderToStaticMarkup(
    createElement(SwapIdleForm, {
      amount: "100",
      fromTokens: [],
      missingUsd: "10",
      onAmountChange: () => undefined,
      onOpenDestPicker: () => undefined,
      onOpenSourcePicker: () => undefined,
      onRestoreAuto: () => undefined,
      showRestoreAuto: true,
      swapType: "exactOut",
      totalBalance: "90",
      usdValue: "100",
    })
  );
  assert.ok(markup.includes("Reduce the amount or choose another asset."));
  assert.ok(markup.includes(">AUTO</button>"));
  assert.ok(!markup.includes("Multi-assets Mode"));
  assert.ok(!markup.includes("Add assets"));
});

test("selecting source token on destination deselects it from source in single mode", () => {
  const result = removeTokenFromSources([source], source, true);
  assert.equal(result.removed, true);
  assert.deepEqual(result.sources, []);
});

test("selecting source token on destination deselects it from source in multi mode", () => {
  const tokenB: SwapTokenOption = {
    ...source,
    chainId: 10,
    symbol: "OP",
  };
  const result = removeTokenFromSources([source, tokenB], source, false);
  assert.equal(result.removed, true);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].chainId, 10);
});

test("native token addresses match across empty, 0x000, and 0xeee representations", () => {
  const nativeEmpty: SwapTokenOption = {
    chainId: 42_161,
    symbol: "ETH",
    contractAddress: "",
  };
  const nativeZero: SwapTokenOption = {
    chainId: 42_161,
    symbol: "ETH",
    contractAddress: "0x0000000000000000000000000000000000000000",
  };
  const nativeEee: SwapTokenOption = {
    chainId: 42_161,
    symbol: "ETH",
    contractAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  };

  assert.equal(isSameTokenOption(nativeEmpty, nativeZero), true);
  assert.equal(isSameTokenOption(nativeEmpty, nativeEee), true);
  assert.equal(isSameTokenOption(nativeZero, nativeEee), true);

  const result = removeTokenFromSources([nativeEmpty], nativeEee, true);
  assert.equal(result.removed, true);
  assert.deepEqual(result.sources, []);
});

test("selecting matching asset deselects unified source token", () => {
  const unifiedUsdc: SwapTokenOption = {
    symbol: "USDC",
    isUnified: true,
    unifiedSymbol: "USDC",
    sourceTokens: [
      {
        chainId: 42_161,
        symbol: "USDC",
        contractAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      },
      {
        chainId: 10,
        symbol: "USDC",
        contractAddress: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
      },
    ],
  };
  const destArbUsdc: SwapTokenOption = {
    chainId: 42_161,
    symbol: "USDC",
    contractAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  };

  // Single mode deselects unified asset entirely
  const singleResult = removeTokenFromSources([unifiedUsdc], destArbUsdc, true);
  assert.equal(singleResult.removed, true);
  assert.deepEqual(singleResult.sources, []);

  // Multi mode removes matched token from unified sourceTokens
  const multiResult = removeTokenFromSources([unifiedUsdc], destArbUsdc, false);
  assert.equal(multiResult.removed, true);
  assert.equal(multiResult.sources.length, 1);
  assert.equal(multiResult.sources[0].sourceTokens?.length, 1);
  assert.equal(multiResult.sources[0].sourceTokens?.[0].chainId, 10);
});

test("sortTokensWithBalancesFirst sorts tokens with balance first by USD descending then remaining tokens", () => {
  const tokenWithHighBalance: SwapTokenOption = {
    chainId: 1,
    symbol: "ETH",
    name: "Ether",
    contractAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    decimals: 18,
    balance: "1.0",
    totalBalance: "1.0",
    balanceInFiat: "$2500.00",
    totalBalanceInFiat: "$2500.00",
    hasBalance: true,
  };
  const tokenWithLowBalance: SwapTokenOption = {
    chainId: 8453,
    symbol: "USDC",
    name: "USD Coin",
    contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    decimals: 6,
    balance: "50.0",
    totalBalance: "50.0",
    balanceInFiat: "$50.00",
    totalBalanceInFiat: "$50.00",
    hasBalance: true,
  };
  const tokenWithZeroBalance1: SwapTokenOption = {
    chainId: 1,
    symbol: "DAI",
    name: "Dai",
    contractAddress: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
    decimals: 18,
    balance: "0",
    totalBalance: "0",
    balanceInFiat: "$0.00",
    totalBalanceInFiat: "$0.00",
    hasBalance: false,
  };
  const tokenWithZeroBalance2: SwapTokenOption = {
    chainId: 42_161,
    symbol: "ARB",
    name: "Arbitrum",
    contractAddress: "0x912CE59144191C1204E64559FE8253a0e49E6548",
    decimals: 18,
    balance: "0",
    totalBalance: "0",
    balanceInFiat: "$0.00",
    totalBalanceInFiat: "$0.00",
    hasBalance: false,
  };

  assert.equal(tokenHasBalance(tokenWithHighBalance), true);
  assert.equal(tokenHasBalance(tokenWithLowBalance), true);
  assert.equal(tokenHasBalance(tokenWithZeroBalance1), false);
  assert.equal(tokenHasBalance(tokenWithZeroBalance2), false);

  const unsorted = [
    tokenWithZeroBalance1,
    tokenWithLowBalance,
    tokenWithZeroBalance2,
    tokenWithHighBalance,
  ];

  const sorted = sortTokensWithBalancesFirst(unsorted);

  // Both tokens with balance must come before tokens with 0 balance
  assert.equal(sorted[0].symbol, "ETH");
  assert.equal(sorted[1].symbol, "USDC");
  assert.equal(sorted[2].hasBalance, false);
  assert.equal(sorted[3].hasBalance, false);
});

test("deriveTokenOptions preserves native and Relay-standard USDC on Arc", () => {
  const fakeUserAssets: UserAsset[] = [
    {
      symbol: "USDC",
      name: "USD Coin",
      decimals: 18,
      breakdown: [
        {
          chain: { id: ARC_CHAIN_ID, name: "Arc" },
          contractAddress: "0x0000000000000000000000000000000000000000",
          balance: "100.0",
          totalBalance: "100.0",
          balanceInFiat: "$100.00",
          symbol: "USDC",
        },
        {
          // Relay's standard Arc USDC representation must remain selectable.
          chain: { id: ARC_CHAIN_ID, name: "Arc" },
          contractAddress: "0x3600000000000000000000000000000000000000",
          balance: "50.0",
          totalBalance: "50.0",
          balanceInFiat: "$50.00",
          symbol: "USDC",
        },
        {
          // Non-USDC token on Arc - should be preserved!
          chain: { id: ARC_CHAIN_ID, name: "Arc" },
          contractAddress: "0x1111111111111111111111111111111111111111",
          balance: "2.0",
          totalBalance: "2.0",
          balanceInFiat: "$2.00",
          symbol: "ARC",
        },
      ],
    },
  ];

  const derived = deriveTokenOptions(fakeUserAssets, null);
  const arcTokens = derived.filter((t) => t.chainId === ARC_CHAIN_ID);

  assert.equal(arcTokens.length, 3);
  const nativeUsdc = arcTokens.find((t) => t.symbol === "USDC");
  assert.ok(nativeUsdc);
  assert.equal(nativeUsdc.contractAddress, ZERO_ADDRESS);
  const relayUsdc = arcTokens.find(
    (t) =>
      t.symbol === "USDC" &&
      t.contractAddress === "0x3600000000000000000000000000000000000000"
  );
  assert.ok(relayUsdc);
  const otherToken = arcTokens.find((t) => t.symbol === "ARC");
  assert.ok(otherToken);
  assert.equal(
    otherToken.contractAddress,
    "0x1111111111111111111111111111111111111111"
  );
});

test("mergeRelayTokensIntoLifi preserves Relay-standard Arc USDC and excludes unknown Arc ERC20 USDC", () => {
  const lifiTokens = {
    "1": [
      {
        address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        symbol: "ETH",
        name: "Ether",
        decimals: 18,
      },
      {
        address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
      },
    ],
    "5042": [
      {
        address: "0x171A4217b86A807A64eB94757Db6849fb4bDbAA0",
        symbol: "cirBTC",
        name: "cirBTC",
        decimals: 8,
      },
    ],
  };

  const relayTokensByChain = {
    1: [
      // Duplicate native ETH with 0x0 address - should be deduplicated against 0xeee
      {
        address: "0x0000000000000000000000000000000000000000",
        symbol: "ETH",
        name: "Ether",
        decimals: 18,
      },
      // Duplicate USDC with uppercase address - should be deduplicated
      {
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
      },
      // New token on chain 1 - should be added
      {
        address: "0xdac17f958d2ee523a2206206994597c13d831ec7",
        symbol: "USDT",
        name: "Tether USD",
        decimals: 6,
      },
    ],
    5042: [
      // Arc standard USDC representation - supported by Relay.
      {
        address: "0x3600000000000000000000000000000000000000",
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
      },
      // Arc ERC20 USDC with different non-native address - MUST be excluded
      {
        address: "0xb67f50fde86e09b5da963c4251cbd4788b151ed5",
        symbol: "USDC",
        name: "FatCatBatRatWifHat",
        decimals: 18,
      },
      // Arc other ERC20 token (ARGUSCAT) - MUST be added
      {
        address: "0x57d4ed2dcdb2d34814330d280a4d7179b179b9c4",
        symbol: "ARGUSCAT",
        name: "ArgusCat",
        decimals: 18,
      },
      // Arc other ERC20 token (WETH) - MUST be added
      {
        address: "0x128cc466b61f542da60c70e3aa11c10e19b84edb",
        symbol: "WETH",
        name: "Wrapped Ether",
        decimals: 18,
      },
    ],
  };

  const merged = mergeRelayTokensIntoLifi(lifiTokens, relayTokensByChain);

  // Chain 1: had 2 tokens, 1 new added (USDT), duplicates skipped -> total 3
  assert.equal(merged["1"].length, 3);
  assert.ok(merged["1"].find((t) => t.symbol === "USDT"));

  // Chain 5042: had 1 token (cirBTC), 3 new added (USDC, ARGUSCAT, WETH).
  assert.equal(merged["5042"].length, 4);
  assert.ok(merged["5042"].find((t) => t.symbol === "cirBTC"));
  assert.equal(
    merged["5042"]
      .find((t) => t.symbol === "USDC")
      ?.providers?.includes("relay"),
    true
  );
  assert.ok(merged["5042"].find((t) => t.symbol === "ARGUSCAT"));
  assert.ok(merged["5042"].find((t) => t.symbol === "WETH"));
});

test("getCachedReceiveTokenMatch handles tokens other than USDC without ReferenceError", () => {
  // Non-USDC token (e.g. USDT, ETH) should not throw ReferenceError
  const ethToken: SwapTokenOption = {
    chainId: 1,
    symbol: "ETH",
    name: "Ethereum",
    contractAddress: "0x0000000000000000000000000000000000000000",
    decimals: 18,
  };
  assert.doesNotThrow(() => {
    getCachedReceiveTokenMatch(ethToken);
  });

  // Arc native USDC check
  const arcNativeUsdcToken: SwapTokenOption = {
    chainId: ARC_CHAIN_ID,
    symbol: "USDC",
    name: "USD Coin",
    contractAddress: ZERO_ADDRESS,
    decimals: 18,
  };
  assert.doesNotThrow(() => {
    getCachedReceiveTokenMatch(arcNativeUsdcToken);
  });
});

test("0x0A3B763d66c0e8c7555c986A3701E1DC1Bf3954F is hidden in both source and receive token options", () => {
  const hiddenTokenAddress = "0x0A3B763d66c0e8c7555c986A3701E1DC1Bf3954F";
  assert.equal(isExcludedTokenAddress(hiddenTokenAddress), true);
  assert.equal(isExcludedTokenAddress(hiddenTokenAddress.toLowerCase()), true);
  assert.equal(isExcludedTokenAddress(hiddenTokenAddress.toUpperCase()), true);

  // 1. Source: deriveTokenOptions excludes it
  const fakeUserAssets: UserAsset[] = [
    {
      symbol: "USDG",
      name: "Global Dollar",
      decimals: 6,
      breakdown: [
        {
          chain: { id: 4663, name: "Robinhood" },
          contractAddress: hiddenTokenAddress,
          balance: "10.0",
          totalBalance: "10.0",
          balanceInFiat: "$10.00",
          symbol: "USDG",
        },
        {
          chain: { id: 4663, name: "Robinhood" },
          contractAddress: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
          balance: "20.0",
          totalBalance: "20.0",
          balanceInFiat: "$20.00",
          symbol: "USDG",
        },
      ],
    },
  ];

  const derived = deriveTokenOptions(fakeUserAssets, null);
  assert.equal(
    derived.some(
      (t) =>
        t.contractAddress.toLowerCase() === hiddenTokenAddress.toLowerCase()
    ),
    false
  );
  assert.equal(
    derived.some(
      (t) =>
        t.contractAddress.toLowerCase() ===
        "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168".toLowerCase()
    ),
    true
  );

  // 2. Receive: parseRawReceiveTokens excludes it
  const rawTokensData = {
    tokens: {
      "4663": [
        {
          address: hiddenTokenAddress,
          symbol: "USDG",
          name: "Global Dollar",
          decimals: 6,
        },
        {
          address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
          symbol: "USDG",
          name: "Global Dollar",
          decimals: 6,
        },
      ],
    },
  };

  const parsedReceive = parseRawReceiveTokens(rawTokensData as any, null, null);
  assert.equal(
    parsedReceive.some(
      (t) =>
        t.contractAddress.toLowerCase() === hiddenTokenAddress.toLowerCase()
    ),
    false
  );
  assert.equal(
    parsedReceive.some(
      (t) =>
        t.contractAddress.toLowerCase() ===
        "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168".toLowerCase()
    ),
    true
  );

  // 3. Receive: mergeRelayTokensIntoLifi excludes it
  const lifiTokens = { "4663": [] };
  const relayTokens = {
    4663: [
      {
        address: hiddenTokenAddress,
        symbol: "USDG",
        name: "Global Dollar",
        decimals: 6,
      },
    ],
  };
  const mergedRelay = mergeRelayTokensIntoLifi(lifiTokens, relayTokens);
  assert.equal(
    (mergedRelay["4663"] ?? []).some(
      (t) =>
        (t.address ?? "").toLowerCase() === hiddenTokenAddress.toLowerCase()
    ),
    false
  );
});
