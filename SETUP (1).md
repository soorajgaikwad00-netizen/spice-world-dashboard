# Deploying the auto-loading dashboard

Two files: `Code.gs` (backend) and `Index.html` (the dashboard). The sheet ID is
already wired in — `1KeUcDvP2eTCfarc1w9LgxB6nsHFuGxL5xGacqgWBaUA`.

## 1. Create the project

1. Go to **script.google.com → New project**, name it *SpiceWorld Dashboard*.
2. Replace the contents of `Code.gs` with the `Code.gs` from this bundle.
3. **File → New → HTML file**, name it exactly `Index` (Apps Script adds the
   `.html` itself). Paste in `Index.html`.
4. Save.

## 2. Authorise, and check it can read the sheet

In the editor, pick `testRead` from the function dropdown and **Run**. Approve
the permission prompt (Sheets + Drive, read-only in practice). The execution log
should list every tab with its row and column counts and the first few headers.

If it logs `FAILED: Cannot open that spreadsheet`, the account you authorised
with cannot see the file — share the sheet with that account, or change
`DEFAULT_SHEET_ID`.

## 3. Deploy as a web app

**Deploy → New deployment → Web app**

| Setting | Value |
|---|---|
| Execute as | **Me** |
| Who has access | *Anyone with Google account*, or your Workspace domain |

`Execute as: Me` matters: it means colleagues can open the dashboard and see the
numbers **without** needing access to the underlying sheet. Open the deployment
URL — the dashboard loads the sheet on open, no upload step.

After editing either file, use **Deploy → Manage deployments → Edit → Version:
New version**, or the URL keeps serving the old code.

## 4. How the live link behaves

- On open it reads every visible tab, stacks tabs that share a schema, and maps
  columns to the funnel automatically.
- Every 45 seconds it asks only for the sheet's last-modified stamp. It pulls
  the full sheet only when that stamp has moved.
- Your month and dimension filters, sort column and page survive a background
  refresh. A filter is dropped only if its value has disappeared from the sheet.
- Polling pauses while the tab is in the background and checks immediately when
  you come back to it.
- If the backend fails, the dashboard keeps showing the last good data, reveals
  the Data sources panel, and retries on a doubling delay up to 10 minutes.
- The parsed workbook is cached for 10 minutes, split across cache keys because
  a single `CacheService` value is capped at 100 KB.

## 5. One caveat worth knowing

The last-modified stamp moves when a person or script edits the file. It does
**not** move when a volatile formula (`IMPORTRANGE`, `NOW`, `GOOGLEFINANCE`)
recalculates by itself, because Drive sees no edit.

If this sheet is fed by `IMPORTRANGE`, set `FORCE_HASH = true` near the top of
`Code.gs`. Polling then compares a checksum of every cell, which catches those
changes at the cost of reading the whole sheet on each check.

## 6. Changing the source

- Different sheet permanently → edit `DEFAULT_SHEET_ID`.
- Different sheet occasionally → **Data sources** in the top bar, paste any
  Sheets link or ID, **Add spreadsheet link**. Uploaded `.xlsx` files still work
  there too, and sit alongside the linked sheet rather than replacing it.

## 7. Limits, if the sheet grows

In `Code.gs`: `MAX_CELLS` (400,000 across all tabs) and `MAX_ROWS_PER_SHEET`
(20,000). Tabs beyond the limit are skipped and named in the status line under
the Data sources panel rather than failing the whole load.
