// "قريبًا" (Coming Soon): a planned feature that is not available yet. Used for AI, deferred by the
// owner until a separate activation task is approved. It never implies the feature works.
import { Badge } from '@/components/ui/badge';

export function ComingSoonBadge() {
  return (
    <Badge variant="outline" data-testid="coming-soon">
      قريبًا
    </Badge>
  );
}
