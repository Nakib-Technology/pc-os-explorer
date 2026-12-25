import fs from "node:fs/promises";
import path from "node:path";

const DATA_FILE = path.resolve("./data.json");

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9"
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function scrapeStarTechPrice(model) {
  const query = encodeURIComponent(`${model.company} ${model.modelName}`);
  const searchUrl = model.starTechUrl || `https://www.startech.com.bd/product/search?search=${query}`;
  try {
    const html = await fetchText(searchUrl);
    const metaMatch = html.match(/property=["']product:price:amount["'][^>]*content=["'](\d+)["']/i);
    if (metaMatch) {
      const price = parseInt(metaMatch[1], 10);
      if (price >= 500) return { price, url: searchUrl };
    }
    const blocks = [...html.matchAll(/class=["']p-item-price["'][^>]*>([\s\S]*?)<\/div>/gi)];
    for (const b of blocks) {
      const priceMatch = b[1].match(/([\d,]{3,8})\s*(?:৳|&#2547;)/i);
      if (priceMatch) {
        const price = parseInt(priceMatch[1].replace(/,/g, ""), 10);
        if (price >= 500) return { price, url: searchUrl };
      }
    }
  } catch (err) {
    console.warn(`[StarTech] Skip ${model.company} ${model.modelName}: ${err.message}`);
  }
  return null;
}

async function scrapeNeweggPrice(model) {
  const query = encodeURIComponent(`${model.company} ${model.modelName}`);
  const searchUrl = model.neweggUrl || `https://www.newegg.com/p/pl?d=${query}`;
  try {
    const html = await fetchText(searchUrl);
    const jsonLdMatch = html.match(/"price"\s*:\s*"?([\d,]+\.?\d*)"?/);
    if (jsonLdMatch) {
      const price = Math.round(parseFloat(jsonLdMatch[1].replace(/,/g, "")));
      if (price >= 15 && price < 10000) return { price, url: searchUrl };
    }
    const gridMatch = html.match(/class=["']price-current["'][^>]*>[\s\S]*?<strong>([\d,]+)<\/strong>/i);
    if (gridMatch) {
      const price = parseInt(gridMatch[1].replace(/,/g, ""), 10);
      if (price >= 15 && price < 10000) return { price, url: searchUrl };
    }
  } catch (err) {
    console.warn(`[Newegg] Skip ${model.company} ${model.modelName}: ${err.message}`);
  }
  return null;
}

async function scrapeMetaPcsPrebuilts() {
  try {
    const jsonText = await fetchText("https://www.metapcs.com/products.json?limit=8");
    const parsed = JSON.parse(jsonText);
    return (parsed.products || [])
      .filter((p) => p.variants && p.variants.length > 0 && parseFloat(p.variants[0].price) > 400)
      .slice(0, 6)
      .map((p) => ({
        title: p.title,
        priceUsd: Math.round(parseFloat(p.variants[0].price)),
        url: `https://www.metapcs.com/products/${p.handle}`
      }));
  } catch (err) {
    console.warn(`[MetaPCs] Skip prebuilts: ${err.message}`);
    return null;
  }
}

async function updateExchangeRates(regions) {
  try {
    const jsonText = await fetchText("https://open.er-api.com/v6/latest/USD");
    const data = JSON.parse(jsonText);
    if (data?.result === "success" && data.rates) {
      for (const r of regions) {
        if (data.rates[r.code]) r.rate = Number(data.rates[r.code].toFixed(2));
      }
      console.log("[FX] Updated live currency exchange rates.");
    }
  } catch (err) {
    console.warn(`[FX] Skip rates: ${err.message}`);
  }
}

async function run() {
  console.log("🔄 Starting GitHub Actions store sync...");
  const raw = await fs.readFile(DATA_FILE, "utf8");
  const catalog = JSON.parse(raw);

  await updateExchangeRates(catalog.regions);

  for (const model of catalog.models) {
    const st = await scrapeStarTechPrice(model);
    if (st) {
      model.bdt = st.price;
      model.priceSourceBd = "Star Tech BD";
      console.log(`✅ [StarTech] ${model.company} ${model.modelName}: ৳${st.price}`);
    }
    await sleep(300);

    const ne = await scrapeNeweggPrice(model);
    if (ne) {
      model.usd = ne.price;
      model.priceSourceUs = "Newegg US";
      console.log(`✅ [Newegg]   ${model.company} ${model.modelName}: $${ne.price}`);
    }
    await sleep(300);
  }

  const metaBuilds = await scrapeMetaPcsPrebuilts();
  if (metaBuilds && metaBuilds.length > 0) {
    catalog.metaPcsPrebuilts = metaBuilds;
    console.log(`✅ [MetaPCs]  Synced ${metaBuilds.length} live systems.`);
  }

  catalog.lastUpdated = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  await fs.writeFile(DATA_FILE, JSON.stringify(catalog, null, 2), "utf8");
  console.log(`🎉 Done! Updated ${catalog.lastUpdated}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
