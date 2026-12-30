// The phone's real network for Data saver (data/dataSaver.ts). Meeting Dec 14: in airplane mode with Wi-Fi on, the
// NitroUI app still said "mobile data", because without a native answer every network counted as metered. Here the
// answer is the transport the phone is actually using right now (expo-network: Android ConnectivityManager, iOS
// NWPathMonitor): only a cellular connection is metered. Wi-Fi, Ethernet and airplane mode + Wi-Fi are not.

import * as Network from 'expo-network'
import { phoneData, type PhoneData } from '../data/dataSaver'

function read(state: Network.NetworkState): PhoneData | undefined {
  // Not connected, or the phone doesn't say: keep the last answer (a reconnect sends a new one)
  if (!state.type || state.type === Network.NetworkStateType.UNKNOWN || state.type === Network.NetworkStateType.NONE) return undefined
  return { metered: state.type === Network.NetworkStateType.CELLULAR, restrictBackground: 'disabled' }
}

/** What the phone is on now, in words for Preferences ("Wi-Fi", "Mobile data", "No connection"). */
export function transportWord(state: Network.NetworkState | undefined): string {
  switch (state?.type) {
    case Network.NetworkStateType.WIFI:
      return 'Wi-Fi'
    case Network.NetworkStateType.CELLULAR:
      return 'Mobile data'
    case Network.NetworkStateType.ETHERNET:
      return 'Ethernet'
    case Network.NetworkStateType.NONE:
      return 'No connection'
    default:
      return state?.isConnected ? 'Connected' : 'No connection'
  }
}

/** Starts listening; the phone's word lands in phoneData, which Data saver reads. */
export function watchNetwork(): () => void {
  const apply = (s: Network.NetworkState) => {
    const v = read(s)
    if (v) phoneData.set(v)
  }
  try {
    void Network.getNetworkStateAsync().then(apply, () => {})
    const sub = Network.addNetworkStateListener(apply)
    return () => sub.remove()
  } catch {
    // No native module (an older dev build): Data saver treats the network as metered, as before
    return () => {}
  }
}

export { useNetworkState } from 'expo-network'
