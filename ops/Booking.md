# PALS consultation booking

The existing site enables online scheduling when Render receives both PALS_BOOKING_URL and PALS_BOOKING_SECRET. Until then it uses the existing checkout link.

1. Open the business-owned Apps Script project. Copy Booking.gs into it and add the advanced Google Calendar service (v3).
2. Run initializeBookingOffice as palsus2023@gmail.com and approve its scopes. It creates a private spreadsheet and a five-minute reconciliation trigger. Keep the Sheet private.
3. Set STRIPE_BOOKING_KEY in Script Properties using a restricted Stripe key with Checkout Sessions read and write access. Use a test-mode key for acceptance testing first. Deploy as a web app that runs as the business account and accepts network requests. The application checks BOOKING_SECRET before taking any action.
4. Set the deployment URL and matching secret in Render as PALS_BOOKING_URL and PALS_BOOKING_SECRET. Keep these out of source control. Test using an isolated Render environment or local Render server configuration before setting them on the public service.
5. Test a card payment, checkout cancellation and expiry, overlapping requests for the same slot, delayed reconciliation, and Calendar invitation delivery with a Meet link. Enable live mode only after those checks pass.

The Sheet contains payment and booking status. Review rows marked review manually in Stripe and Calendar. A checked-out customer is invited only after server-side confirmation of the exact charge and booking reference. Calendar sends the invitation. Failed or conflicting Google Calendar events can require rescheduling or refund handling. This project does not collect legal documents.
