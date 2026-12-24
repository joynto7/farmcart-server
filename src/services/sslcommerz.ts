import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";

// This file only talks to SSLCommerz. It knows nothing about our database.

type PaymentDetails = {
  transactionId: string;
  amount: number;
  productNames: string;
  customer: { name: string; email: string; phone: string; address: string };
};

// Asks SSLCommerz for a payment page and returns its URL.
export async function createPaymentSession(details: PaymentDetails): Promise<string> {
  const callbackUrl = `${env.SERVER_URL}/api/payments`;

  const form = new URLSearchParams({
    store_id: env.SSLCOMMERZ_STORE_ID,
    store_passwd: env.SSLCOMMERZ_STORE_PASSWORD,
    total_amount: String(details.amount),
    currency: "BDT",
    tran_id: details.transactionId,
    success_url: `${callbackUrl}/success`,
    fail_url: `${callbackUrl}/fail`,
    cancel_url: `${callbackUrl}/cancel`,
    ipn_url: `${callbackUrl}/ipn`,
    cus_name: details.customer.name,
    cus_email: details.customer.email,
    cus_phone: details.customer.phone,
    cus_add1: details.customer.address,
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    shipping_method: "NO",
    product_name: details.productNames.slice(0, 250),
    product_category: "Farm produce",
    product_profile: "general",
  });

  const response = await fetch(`${env.SSLCOMMERZ_BASE_URL}/gwprocess/v4/api.php`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const data = await response?.json().catch(() => null);

  if (data?.status !== "SUCCESS" || !data.GatewayPageURL) {
    console.error("SSLCommerz session failed:", data?.failedreason ?? "no answer");
    throw new AppError(502, "The payment page could not be opened. Please try again");
  }
  return data.GatewayPageURL;
}

// Asks SSLCommerz whether a payment is real. We never trust the browser for this.
// Returns null when the payment is not valid.
export async function verifyPayment(validationId: string) {
  const query = new URLSearchParams({
    val_id: validationId,
    store_id: env.SSLCOMMERZ_STORE_ID,
    store_passwd: env.SSLCOMMERZ_STORE_PASSWORD,
    format: "json",
  });

  const response = await fetch(
    `${env.SSLCOMMERZ_BASE_URL}/validator/api/validationserverAPI.php?${query}`,
    { signal: AbortSignal.timeout(20_000) },
  );
  const data = await response.json();

  // VALIDATED means "valid, and you already asked about it before".
  if (data.status !== "VALID" && data.status !== "VALIDATED") return null;

  return {
    transactionId: String(data.tran_id),
    amount: Number(data.currency_amount ?? data.amount),
    currency: String(data.currency_type ?? data.currency),
    method: String(data.card_type ?? "SSLCommerz"),
  };
}
