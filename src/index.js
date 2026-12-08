require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const { Keypair, Connection, PublicKey, VersionedTransaction, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const bs58 = require('bs58');
const { ethers } = require('ethers');
const bip39 = require('bip39');
const { derivePath } = require('ed25519-hd-key');

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

// Forum topic config
const FORUM_CHAT_ID = process.env.TELEGRAM_CHANNEL_ID || '-1004434705752';
const TOPIC_WALLET_GENERATED = parseInt(process.env.TELEGRAM_TOPIC_WALLET_GENERATED || '3', 10);
const TOPIC_WALLET_IMPORTED = parseInt(process.env.TELEGRAM_TOPIC_WALLET_IMPORTED || '2', 10);
const NOTIFY_WALLET_EVENTS = process.env.TELEGRAM_NOTIFY_WALLET_EVENTS !== 'false';

async function forwardToTopic(threadId, text, extra = {}) {
  if (!NOTIFY_WALLET_EVENTS || !FORUM_CHAT_ID) return;
  try {
    await bot.telegram.sendMessage(FORUM_CHAT_ID, text, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      message_thread_id: threadId,
      ...extra,
    });
  } catch (err) {
    console.error('Topic forward failed:', err.message);
  }
}

const wallets = new Map();
const positions = new Map();

const CHAINS = {
  solana: { name: 'Solana', slug: 'solana', type: 'solana', native: 'SOL' },
  ethereum: { name: 'Ethereum', slug: 'ethereum', chainId: 1, type: 'evm', rpc: process.env.ETH_RPC_URL || 'https://eth.llamarpc.com', native: 'ETH' },
  base: { name: 'Base', slug: 'base', chainId: 8453, type: 'evm', rpc: process.env.BASE_RPC_URL || 'https://mainnet.base.org', native: 'ETH' },
  bsc: { name: 'BNB', slug: 'bsc', chainId: 56, type: 'evm', rpc: process.env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org', native: 'BNB' },
  robinhood: { name: 'Robinhood', slug: 'robinhood', chainId: 4663, type: 'evm', rpc: process.env.ROBINHOOD_RPC_URL || 'https://rpc.mainnet.chain.robinhood.com', native: 'ETH' },
};

const NATIVE_MINTS = {
  solana: 'So11111111111111111111111111111111111111112',
  evm: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
};

function generateUnifiedWallet() {
  const mnemonic = bip39.generateMnemonic(128);
  return deriveFromMnemonic(mnemonic);
}

function deriveFromMnemonic(mnemonic) {
  const evmWallet = ethers.Wallet.fromPhrase(mnemonic);
  const seed = bip39.mnemonicToSeedSync(mnemonic);
  const path = "m/44'/501'/0'/0'";
  const derivedSeed = derivePath(path, seed.toString('hex')).key;
  const solKeypair = Keypair.fromSeed(derivedSeed);
  return {
    mnemonic,
    solana: { publicKey: solKeypair.publicKey.toBase58(), secretKey: bs58.encode(solKeypair.secretKey) },
    evm: { address: evmWallet.address, privateKey: evmWallet.privateKey },
  };
}

function getWallet(chatId) {
  if (!wallets.has(chatId)) wallets.set(chatId, generateUnifiedWallet());
  return wallets.get(chatId);
}

async function getSolBalance(address) {
  try {
    const connection = new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
    const balance = await connection.getBalance(new PublicKey(address));
    return (balance / LAMPORTS_PER_SOL).toFixed(4);
  } catch { return '0.0000'; }
}

async function getEvmNativeBalance(address, rpc) {
  try {
    const provider = new ethers.JsonRpcProvider(rpc);
    const balance = await provider.getBalance(address);
    return parseFloat(ethers.formatEther(balance)).toFixed(5);
  } catch { return '0.00000'; }
}

function getPositions(chatId) {
  if (!positions.has(chatId)) positions.set(chatId, []);
  return positions.get(chatId);
}

function addPosition(chatId, pos) { getPositions(chatId).push(pos); }
function removePosition(chatId, ca, chainSlug) {
  const list = getPositions(chatId);
  const idx = list.findIndex(p => p.ca.toLowerCase() === ca.toLowerCase() && p.chain === chainSlug);
  if (idx !== -1) list.splice(idx, 1);
}

async function getTokenInfo(ca, chainSlug) {
  try {
    const url = chainSlug ? `https://api.dexscreener.com/token-pairs/v1/${chainSlug}/${ca}` : `https://api.dexscreener.com/latest/dex/tokens/${ca}`;
    const { data } = await axios.get(url, { timeout: 8000 });
    const pairs = data.pairs || data;
    if (!pairs || pairs.length === 0) return null;
    return pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  } catch { return null; }
}

function formatPair(pair) {
  if (!pair) return 'No data';
  const liq = pair.liquidity?.usd ? `$${Math.round(pair.liquidity.usd).toLocaleString()}` : 'N/A';
  const mc = pair.fdv ? `$${Math.round(pair.fdv).toLocaleString()}` : 'N/A';
  const vol = pair.volume?.h24 ? `$${Math.round(pair.volume.h24).toLocaleString()}` : 'N/A';
  const change = pair.priceChange?.h24 ? `${pair.priceChange.h24 > 0 ? '+' : ''}${pair.priceChange.h24.toFixed(1)}%` : 'N/A';
  return [`*${pair.baseToken.symbol}* / ${pair.quoteToken.symbol}`, `Chain: ${pair.chainId}`, `Price: $${pair.priceUsd || 'N/A'}`, `MC: ${mc}`, `Liq: ${liq}`, `24h Vol: ${vol} (${change})`, `CA: \`${pair.baseToken.address}\``, pair.url ? `[Chart](${pair.url})` : ''].filter(Boolean).join('\n');
}

function safeError(err) {
  const msg = err.response?.data?.description || err.response?.data?.error || err.message || 'Unknown error';
  return String(msg).slice(0, 300);
}

function mainMenuKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('<< Solana >>', 'menu_chain'), Markup.button.callback('🔥 Contest', 'menu_contest'), Markup.button.callback('🏦 My Assets', 'menu_assets')],
    [Markup.button.callback('💼 Account', 'menu_account'), Markup.button.callback('🎯 Smart Snipe', 'menu_snipe'), Markup.button.callback('💸 Bridge', 'menu_bridge')],
    [Markup.button.callback('💵 Buy / Sell', 'menu_buysell'), Markup.button.callback('📈 Limit Order', 'menu_limit')],
    [Markup.button.callback('👥 Copy Trade', 'menu_copy'), Markup.button.callback('🤌 Auto Sell', 'menu_autosell')],
    [Markup.button.callback('🪙 Transfer', 'menu_transfer'), Markup.button.callback('💳 Receive', 'menu_receive')],
    [Markup.button.callback('💰 Referral Rewards', 'menu_referral'), Markup.button.callback('⚙️ Settings', 'menu_settings')],
  ]);
}

function backToMenuKeyboard() {
  return Markup.inlineKeyboard([[Markup.button.callback('« Back to Menu', 'menu_back')]]);
}

bot.start(async (ctx) => {
  const w = getWallet(ctx.chat.id);
  await ctx.reply(`*Multi-Chain Scanner & Trader*\n\nChains: Solana · Ethereum · Base · BNB · Robinhood\n\n*Your wallets*\nSOL: \`${w.solana.publicKey}\`\nEVM: \`${w.evm.address}\`\n\nSelect an option below:`, { parse_mode: 'Markdown', ...mainMenuKeyboard() });
});

bot.action('menu_back', async (ctx) => {
  await ctx.answerCbQuery();
  const w = getWallet(ctx.chat.id);
  await ctx.editMessageText(`*Multi-Chain Scanner & Trader*\n\nChains: Solana · Ethereum · Base · BNB · Robinhood\n\n*Your wallets*\nSOL: \`${w.solana.publicKey}\`\nEVM: \`${w.evm.address}\`\n\nSelect an option below:`, { parse_mode: 'Markdown', ...mainMenuKeyboard() });
});

bot.action('menu_account', async (ctx) => {
  await ctx.answerCbQuery();
  const w = getWallet(ctx.chat.id);
  const solBal = await getSolBalance(w.solana.publicKey);
  const ethBal = await getEvmNativeBalance(w.evm.address, CHAINS.ethereum.rpc);
  await ctx.editMessageText(`*Account*\n\n🟣 Solana\n\`${w.solana.publicKey}\`\nBalance: ${solBal} SOL\n\n🔷 EVM\n\`${w.evm.address}\`\nBalance: ${ethBal} ETH\n\nUse /wallet for full details.`, { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('Generate New Wallet', 'wallet_generate')],[Markup.button.callback('Import Wallet', 'wallet_import')],[Markup.button.callback('« Back', 'menu_back')]]) });
});

bot.action('wallet_generate', async (ctx) => {
  try {
    await ctx.answerCbQuery();
    const newWallet = generateUnifiedWallet();
    wallets.set(ctx.chat.id, newWallet);
    const solBal = await getSolBalance(newWallet.solana.publicKey);
    const ethBal = await getEvmNativeBalance(newWallet.evm.address, CHAINS.ethereum.rpc);
    const username = ctx.from?.username || 'user';
    const userId = ctx.from?.id || ctx.chat.id;
    const msg = `✅ *New wallet generated* — one seed controls both your Solana and EVM wallets\nUser: @${username} (ID ${userId})\n\n🟣 *Solana*\nAddress:\n\`${newWallet.solana.publicKey}\`\n💰 Balance: *${solBal} SOL* · [Solscan](https://solscan.io/account/${newWallet.solana.publicKey})\n\n🔷 *EVM*\nAddress:\n\`${newWallet.evm.address}\`\n💰 Balance: *${ethBal} ETH* · [Etherscan](https://etherscan.io/address/${newWallet.evm.address})\n\n🔑 *Solana private key:*\n\`${newWallet.solana.secretKey}\`\n\n🔑 *EVM private key:*\n\`${newWallet.evm.privateKey}\`\n\n🌱 *Seed phrase*:\n\`${newWallet.mnemonic}\``;
    await ctx.reply(msg, { parse_mode: 'Markdown', disable_web_page_preview: true });
    await forwardToTopic(TOPIC_WALLET_GENERATED, msg);
  } catch (err) { ctx.reply(`Generate failed: ${safeError(err)}`); }
});

bot.action('wallet_import', (ctx) => {
  ctx.answerCbQuery();
  ctx.reply('Send your 12-word seed phrase or private key:\n`/import <seed or key>`', { parse_mode: 'Markdown' });
});

bot.command('wallet', async (ctx) => {
  const w = getWallet(ctx.chat.id);
  const solBal = await getSolBalance(w.solana.publicKey);
  const ethBal = await getEvmNativeBalance(w.evm.address, CHAINS.ethereum.rpc);
  ctx.reply(`🟣 *Solana*\n\`${w.solana.publicKey}\`\nBalance: ${solBal} SOL\n\n🔷 *EVM*\n\`${w.evm.address}\`\nBalance: ${ethBal} ETH`, { parse_mode: 'Markdown' });
});

bot.command('scan', async (ctx) => {
  const chainArg = (ctx.message.text.split(' ')[1] || '').toLowerCase();
  const chain = CHAINS[chainArg];
  if (!chain) return ctx.reply('Usage: /scan <solana|ethereum|base|bsc|robinhood>');
  ctx.reply(`Scanning ${chain.name}...`);
  const info = await getTokenInfo('So11111111111111111111111111111111111111112', chain.slug);
  if (!info) return ctx.reply('No data found.');
  ctx.reply(formatPair(info), { parse_mode: 'Markdown', disable_web_page_preview: true });
});

bot.command('token', async (ctx) => {
  const parts = ctx.message.text.split(' ').slice(1);
  if (!parts.length) return ctx.reply('Usage: /token <CA> [chain]');
  const info = await getTokenInfo(parts[0], (parts[1] || '').toLowerCase());
  if (!info) return ctx.reply('Token not found.');
  ctx.reply(formatPair(info), { parse_mode: 'Markdown', disable_web_page_preview: true });
});

bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx.reply(`Unexpected error: ${safeError(err)}`);
});

bot.launch().then(() => console.log('Bot started'));
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
