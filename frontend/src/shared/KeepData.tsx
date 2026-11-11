import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'

import { keepData, restoreKeptData } from './keptData'

/**
 * `owner`'s screens, opening on what the phone kept from last time
 * (keptData.ts) and saving what they load. Give it `key={owner}`, so another
 * person signing in on this phone starts from their own data.
 */
export function KeepData({ owner, children }: { owner: string; children: ReactNode }) {
  const queryClient = useQueryClient()
  // Before the screens below first render, so they open with data.
  useState(() => restoreKeptData(queryClient, owner))
  useEffect(() => keepData(queryClient, owner), [queryClient, owner])
  return children
}
