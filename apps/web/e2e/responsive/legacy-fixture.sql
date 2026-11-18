-- Synthetic historical rows for the CI responsive check ONLY (job-local throwaway PostgreSQL).
-- No real data: the EX-10 workbook never enters the repository or CI. Applied as the job's
-- superuser because the application roles have no write access to these tables by design (D-54).
-- Shapes follow §20.1: a duplicate pair, an evidence gap, an October delegation case, long text.
WITH batch AS (
  INSERT INTO import_batches (source_file_name, source_sha256, row_count, total_amount, report)
  VALUES (
    'ملف-تجريبي-للاختبار-فقط.xlsx',
    repeat('0', 63) || '1',
    4,
    74540.00,
    '{"synthetic": true}'::jsonb
  )
  RETURNING id
)
INSERT INTO legacy_purchase_requests
  (import_batch_id, source_row_no, row_hash, legacy_request_no, raw, original_amount_text,
   normalized_amount, normalization_note, flags, verification_status)
SELECT batch.id, v.row_no, v.row_hash, v.no, v.raw::jsonb, v.original, v.amount, v.note,
       v.flags::legacy_flag[], v.status::legacy_verification_status
FROM batch, (VALUES
  (2, repeat('a', 64), 'PR-T-0001',
   '{"رقم الطلب":"PR-T-0001","المورد":"مؤسسة تجريبية للألمنيوم والزجاج والواجهات المعمارية","البيان":"واجهات زجاجية — Glass façades, synthetic row","المبلغ":"29,130"}',
   '29,130', 29130.00, NULL, '{DUPLICATE_CANDIDATE}', 'NEEDS_REVIEW'),
  (3, repeat('b', 64), 'PR-T-0002',
   '{"رقم الطلب":"PR-T-0002","المورد":"موسسة تجريبية للالمنيوم والزجاج والواجهات المعمارية","البيان":"واجهات زجاجية","المبلغ":"29.13k"}',
   '29.13k', 29130.00, 'اختصار k حُوِّل إلى آلاف (بيانات تجريبية).', '{DUPLICATE_CANDIDATE}', 'NEEDS_REVIEW'),
  (4, repeat('c', 64), 'PR-T-0003',
   '{"رقم الطلب":"PR-T-0003","المعتمد":"اسم مستعار","المبلغ":"16280"}',
   '16280', 16280.00, NULL, '{APPROVAL_EVIDENCE_INCOMPLETE,IDENTITY_UNVERIFIED}', 'UNVERIFIED'),
  (5, repeat('d', 64), NULL,
   '{"المعتمد":"نائب غير موثق","المبلغ":""}',
   NULL, NULL, 'لا يوجد مبلغ في السطر الأصلي.', '{DELEGATION_DOC_NEEDED}', 'UNVERIFIED')
) AS v(row_no, row_hash, no, raw, original, amount, note, flags, status);
