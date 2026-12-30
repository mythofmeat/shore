Feature: Plan limits
  A Claude subscription and agy pay for calls up to a limit in each window of
  time: one of 5 hours and one of a week. Shore follows how full the windows
  are, and holds back background calls, such as wakes, once one is full. A
  NanoGPT subscription pays for the models that it includes.

  Background:
    Given the character "ada"

  Rule: Shore follows how full each window of a plan is

    Scenario: The windows are shown with the usage
      Given ada uses a Claude subscription, and 40% of its 5-hour window is used
      When the user runs "shore usage"
      Then the command shows how full the 5-hour and the weekly window are and when each starts over

    Scenario: A reply from Claude brings a newer reading
      Given the last check found Claude's 5-hour window 40% full
      When a reply from Claude reports that the window is 85% full
      Then Shore takes the window to be 85% full

    Scenario: A call that Claude turns down shows that a window is full
      When Claude turns down a call of ada's because the 5-hour limit is reached
      Then Shore takes the 5-hour window to be full

    Scenario: A window that has started over holds nothing back
      Given Claude's 5-hour window was full at the last reading, and starts over at 14:00
      When a reminder of ada's comes due at 14:05
      Then ada wakes

    Scenario: Claude's windows are remembered over a restart
      Given Claude's weekly window is full
      When the daemon restarts
      Then the window still counts as full

    Scenario Outline: Only background calls wait for a new reading
      Given ada uses a Claude subscription whose windows were last checked 10 minutes ago
      When <event>
      Then Shore checks the windows again, and the call <waits>

      Examples:
        | event                         | waits                   |
        | a reminder of ada's comes due | waits for the answer    |
        | the user sends ada a message  | is made without waiting |

  Rule: A full window stops background calls unless the user has chosen something else

    Scenario: A window is full and the user has set nothing
      Given ada uses a Claude subscription
      When the plan's 5-hour window is full
      Then ada's wakes wait, as they do while a spent budget pauses them
      And no ping is sent to keep a prompt cache warm
      And the user's messages and handovers are still sent to Claude

    Scenario: The user sets a lower limit that stops every call
      Given the config has:
        """
        [plan_limits.five_hour]
        limit_fraction = 0.9
        limit_action = "block"
        """
      And ada uses a Claude subscription whose 5-hour window is 92% full
      When the user sends ada a message
      Then the model is sent nothing
      And the user is told which limit is reached, how full the window is and when it starts over

    Scenario: The user sets a lower limit that stops only wakes
      Given the config has:
        """
        [plan_limits.seven_day]
        limit_fraction = 0.8
        limit_action = "pause_wakes"
        """
      And ada uses a Claude subscription whose weekly window is 82% full
      When a reminder of ada's comes due
      Then the wake waits until the window starts over
      And the user's messages are still sent to Claude

    Scenario: Both windows hold a wake back
      Given both windows of the user's Claude subscription are full
      And ada uses that subscription
      When a reminder of ada's comes due
      Then the reminder says that the wake waits for the weekly window, and when it starts over

    Scenario: Calls that the plan doesn't pay for go on
      Given both windows of the user's Claude subscription are full
      And ada uses a model through OpenRouter
      When a reminder of ada's comes due
      Then ada wakes

    Scenario Outline: A window of agy's stops only the models that it is for
      Given agy has windows for "Gemini Models" and others for "Claude and GPT models"
      And the 5-hour window for "Gemini Models" is full
      And ada uses <model> through agy
      When a reminder of ada's comes due
      Then <outcome>

      Examples:
        | model          | outcome        |
        | a Gemini model | the wake waits |
        | a Claude model | ada wakes      |

  Rule: The user is warned once at each threshold in each window

    Scenario: A window passes its thresholds
      Given the user has set nothing for plan limits
      When ada's replies take the 5-hour window past 80%, 95% and 100%
      Then the user is told each time how full the window is and when it starts over
      And no other reply in that window brings a warning

    Scenario: The warning at the limit says what is held back
      Given the user has set nothing for plan limits
      When a reply of ada's takes the weekly window to 100%
      Then the user is told that background work is paused

  Rule: A NanoGPT subscription pays for the models it includes, and only while it is active

    Scenario Outline: What a reply costs with a NanoGPT subscription
      Given the user's NanoGPT subscription is <state>
      And ada uses a model <included> the subscription
      When ada replies
      Then the reply is recorded as costing <cost>

      Examples:
        | state             | included        | cost                |
        | active            | included in     | nothing             |
        | active            | not included in | its price per token |
        | in a grace period | included in     | its price per token |
        | no longer active  | included in     | its price per token |

    Scenario: What is left of the week is shown with the usage
      Given the user has an active NanoGPT subscription
      When the user runs "shore usage"
      Then the command shows how much of the weekly allowance is left and when it starts over
