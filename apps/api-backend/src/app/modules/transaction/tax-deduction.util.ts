import { BadRequestException } from '@nestjs/common';

/** Customer-facing wording of a TAX_DEDUCTION ledger row (statement, portal). */
export const TAX_DEDUCTION_DESCRIPTION = 'Income tax deducted';

/** Rejects a tax amount for a customer who is not marked as withholding income tax. */
export function assertTaxAllowed(customer: { deductsIncomeTax: boolean }, taxDeducted: number): void {
  if (taxDeducted > 0 && !customer.deductsIncomeTax) {
    throw new BadRequestException(
      'Income tax deduction is not enabled for this customer. Turn it on in the customer profile first.',
    );
  }
}

/**
 * The "amount paid" WhatsApp template variable. The approved templates have no
 * separate tax slot, so the deduction is stated inside the amount itself
 * (single line — Meta rejects newlines in variables).
 */
export function formatPaidAmount(amount: number, taxDeducted?: number): string {
  return taxDeducted && taxDeducted > 0
    ? `${amount} (Income tax deducted: Rs. ${taxDeducted})`
    : String(amount);
}
