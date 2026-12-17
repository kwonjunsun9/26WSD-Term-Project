-- Replaces the generated 24-character invite codes with 6 characters. Old codes and links stop working.
-- The demo team keeps a fixed code.
UPDATE teams SET invite_code = CASE WHEN invite_code IN ('D0EA70000000000000002026', 'DOEATDEMO2026') THEN 'DEAT26' ELSE
  substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
  || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
  || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
  || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
  || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
  || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (random() & 31) + 1, 1)
END
WHERE length(invite_code) = 24 OR invite_code = 'DOEATDEMO2026';
