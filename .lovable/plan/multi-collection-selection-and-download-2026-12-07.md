# Multi-collection selection and download

## User experience

- Add checkboxes to collection rows, with select-all/clear-selected controls for the filtered collection list.
- Keep collection browsing separate from collection selection so users can browse while maintaining a multi-collection download set.
- Add a bottom action to select every product from the selected collections; if none are selected, use the currently open collection.
- Replace the manual “Load more products” button with automatic page loading as users scroll.
- Download selected products from multiple collections in one ZIP while keeping each collection's folder separate and retaining progress and error counts.

## Technical approach

- Track selected collection handles and selected products grouped by collection, so duplicate product handles remain distinct.
- Fetch all pages only when selecting all products or downloading a whole collection; scrolling continues to load the visible collection page-by-page.
- Build a combined client-side ZIP from per-collection exports and aggregate progress/results without changing storefront or media security rules.
- Add regression coverage for collection selection, all-products selection across pages, and export grouping; run the focused tests and verify the preview.
