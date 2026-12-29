import { createContext, useContext } from 'react';

export const ActivityAccessContext = createContext({ allowed: false, loading: true });
export const useActivityAccess = () => useContext(ActivityAccessContext);
