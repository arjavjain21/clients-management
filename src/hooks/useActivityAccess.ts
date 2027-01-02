import { createContext, useContext } from 'react';

export const ActivityAccessContext = createContext({ allowed: false, loading: true, canManageClientStatus: false });
export const useActivityAccess = () => useContext(ActivityAccessContext);
