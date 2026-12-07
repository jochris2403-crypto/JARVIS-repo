import { ExternalLink } from 'lucide-react';
import { useNavigate } from 'react-router';
import { MODULE_HOME } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import type { ModulePanelId } from '../layout/dock-store';

/** The panel header's button that opens the whole module. */
export function OpenModule({ id, name }: { id: ModulePanelId; name: string }) {
  const navigate = useNavigate();
  return (
    <Tooltip content={`Open ${name}`}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={`Open ${name}`}
        onClick={() => void navigate(MODULE_HOME[id])}
      >
        <ExternalLink />
      </Button>
    </Tooltip>
  );
}
