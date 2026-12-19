// Each automatic trigger needs its own approval in addition to manual refresh.
// The retired combined switch must never opt a build into either trial.
pub(super) fn enabled(kind: &str) -> bool {
    allowed(
        kind,
        option_env!("AQUILLA_ENABLE_WEB_REFRESH"),
        option_env!("AQUILLA_ENABLE_NAVIGATION_REFRESH"),
        option_env!("AQUILLA_ENABLE_BACKGROUND_REFRESH"),
    )
}

fn allowed(
    kind: &str,
    web: Option<&str>,
    navigation: Option<&str>,
    background: Option<&str>,
) -> bool {
    web == Some("1")
        && match kind {
            "navigation" => navigation == Some("1"),
            "background" => background == Some("1"),
            _ => false,
        }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_triggers_require_individual_approval_and_web_refresh() {
        let settings = [None, Some("0"), Some("true"), Some("1")];
        for web in settings {
            for nav in settings {
                for bg in settings {
                    let check = |kind| allowed(kind, web, nav, bg);
                    assert_eq!(check("navigation"), (web, nav) == (Some("1"), Some("1")));
                    assert_eq!(check("background"), (web, bg) == (Some("1"), Some("1")));
                    assert!(!check("automatic"));
                }
            }
        }
    }
}
