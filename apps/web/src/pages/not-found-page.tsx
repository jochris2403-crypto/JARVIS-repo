import { Compass } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { MODULE_HOME } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useNames } from '@/lib/names';

export function NotFoundPage() {
  const { pathname } = useLocation();
  const n = useNames();
  return (
    <div className="flex min-h-full items-center justify-center">
      <EmptyState
        icon={Compass}
        title="Page not found"
        description={
          <>
            Nothing lives at <code className="font-mono text-fg">{pathname}</code>.
          </>
        }
        actions={
          <Button variant="primary" asChild>
            <Link to={MODULE_HOME.friday}>Go to {n.module('friday')}</Link>
          </Button>
        }
      />
    </div>
  );
}
