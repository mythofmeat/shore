const MILLIS_PER_SECOND: u64 = 1_000;
const MILLIS_PER_MINUTE: u64 = 60_000;
const MILLIS_PER_HOUR: u64 = 3_600_000;

const MILLIS_PER_TENTH_OF_A_SECOND: u64 = 100;
const MILLIS_PER_HUNDREDTH_OF_A_MINUTE: u64 = 600;
const MILLIS_PER_HUNDREDTH_OF_AN_HOUR: u64 = 36_000;

fn div(value: u64, divisor: u64) -> u64 {
    value.checked_div(divisor).unwrap_or_default()
}

fn rem(value: u64, divisor: u64) -> u64 {
    value.checked_rem(divisor).unwrap_or_default()
}

pub fn format_duration_ms(ms: u64) -> String {
    if ms < MILLIS_PER_SECOND {
        return format!("{ms}ms");
    }
    if ms < MILLIS_PER_MINUTE {
        let whole = div(ms, MILLIS_PER_SECOND);
        let tenths = div(rem(ms, MILLIS_PER_SECOND), MILLIS_PER_TENTH_OF_A_SECOND);
        return format!("{whole}.{tenths}s");
    }
    if ms < MILLIS_PER_HOUR {
        let whole = div(ms, MILLIS_PER_MINUTE);
        let hundredths = div(rem(ms, MILLIS_PER_MINUTE), MILLIS_PER_HUNDREDTH_OF_A_MINUTE);
        return format!("{whole}.{hundredths:02}m");
    }
    let whole = div(ms, MILLIS_PER_HOUR);
    let hundredths = div(rem(ms, MILLIS_PER_HOUR), MILLIS_PER_HUNDREDTH_OF_AN_HOUR);
    format!("{whole}.{hundredths:02}h")
}

#[cfg(test)]
mod tests {
    use super::format_duration_ms;

    #[test]
    fn a_duration_is_shown_in_the_largest_unit_it_reaches_with_a_fraction_of_that_unit() {
        for (ms, shown) in [
            (0, "0ms"),
            (999, "999ms"),
            (1_000, "1.0s"),
            (1_250, "1.2s"),
            (59_999, "59.9s"),
            (60_000, "1.00m"),
            (90_000, "1.50m"),
            (3_599_999, "59.99m"),
            (3_600_000, "1.00h"),
            (5_436_000, "1.51h"),
            (90_000_000, "25.00h"),
        ] {
            assert_eq!(format_duration_ms(ms), shown, "{ms}ms");
        }
    }
}
