#import <Network/Network.h>
#import <stdatomic.h>

// One process-wide monitor. Keep only the cost signal, never interface names.
// Until the first callback, an unknown network follows normal update policy.
bool aquilla_limited_path(void) {
    static atomic_bool limited;
    static nw_path_monitor_t monitor;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        monitor = nw_path_monitor_create();
        if (!monitor) return;
        nw_path_monitor_set_queue(monitor, dispatch_queue_create("app.aquilla.network-cost", DISPATCH_QUEUE_SERIAL));
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            bool costly = nw_path_is_expensive(path);
            if (@available(macOS 10.15, *)) {
                costly |= nw_path_is_constrained(path);
            }
            atomic_store(&limited, costly);
        });
        nw_path_monitor_start(monitor);
    });
    return atomic_load(&limited);
}
