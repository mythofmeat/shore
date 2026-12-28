Feature: Keeping a prompt cache warm
  A prompt cache goes cold some time after it was last read, usually an hour,
  and the next message then costs far more. Shore can keep it warm with pings:
  small calls that read the cache, so that its time starts again. The user turns
  this on for a model with cache_keepalive, which is the time between pings.

  Background:
    Given the character "ada"
    And ada has the threads "Garden" and "Roof"

  Rule: Pings are sent only for a model that asks for them, and only so many after a reply

    Scenario: Keepalive is not set for the model
      Given ada's model has no cache_keepalive
      When ada has replied
      Then no ping is sent

    Scenario Outline: How many pings follow a reply
      Given ada's model has cache_keepalive = "55m"
      And its cache_keepalive_pings is <pings>
      When ada replies at 12:00, and is not called on again
      Then pings are sent at <times>, and none after that

      Examples:
        | pings   | times                  |
        | not set | 12:55                  |
        | 3       | 12:55, 13:50 and 14:45 |

    Scenario: The pings are set too far apart
      Given the cache of ada's model lasts an hour
      When the user runs "shore model setting cache_keepalive 1h"
      Then the setting is saved
      And the user is warned that each ping will come after the cache has gone cold

  Rule: A ping reads the cache and leaves the thread as it is

    Scenario: What a ping sends
      Given ada last replied in "Garden", where the cache is kept warm
      When a ping is due
      Then the model is sent "Garden" as it stands, with a message of one character at the end
      And the model may answer with one token at most
      And nothing is added to "Garden"

  Rule: One thread of a character's is kept warm at a time, and only its replies count

    Scenario: The character replies again after some pings
      Given ada's model has cache_keepalive = "55m" and cache_keepalive_pings = 3
      And two pings have been sent since ada last replied in "Garden"
      When ada replies in "Garden" again
      Then the next ping is due 55 minutes after that reply
      And three pings may follow it

    Scenario: A new thread is given its name after the first reply
      Given ada's model has cache_keepalive = "55m"
      When ada has replied in a new thread, and the model has then given the thread a name
      Then the next ping is still due 55 minutes after that reply

    Scenario: The user opens another thread while one is kept warm
      Given the cache of "Garden" is kept warm
      When the user opens "Roof"
      Then no more pings are sent for "Garden"
      And none is sent for "Roof" until ada has replied there

    Scenario: A wake adds no pings
      Given every ping that may follow ada's last reply has been sent
      When a reminder wakes ada
      Then no ping is sent until ada replies to the user again

    Scenario: The user changes the model while a cache is kept warm
      Given the cache of "Garden" is kept warm
      When the user gives ada another model
      Then no ping is sent to either model until ada has replied with the new one

  Rule: A cache that is kept warm still is after the daemon restarts

    Scenario: The daemon restarts before the next ping
      Given the cache of "Garden" is kept warm, and the next ping is due at 12:55
      When the daemon restarts at 12:30
      Then a ping is sent at 12:55, with "Garden" as it stands

    Scenario Outline: After the restart there is nothing left to keep warm
      Given the cache of "Garden" is kept warm
      When the daemon <restarts>
      Then no ping is sent until ada has replied again

      Examples:
        | restarts                                           |
        | is started again only after the next ping was due  |
        | restarts, and ada has other tools than before      |

  Rule: Shore stops paying for pings that do no good

    Scenario: A ping finds the cache cold
      When a ping of ada's reads nothing from the cache
      Then no more pings are sent until ada replies again

    Scenario: Two pings in a row find the cache cold
      Given a ping of ada's has read nothing from the cache, and neither did ada's reply after it
      When the next ping reads nothing either
      Then no more pings are sent to that model until the daemon restarts
      And "shore status" says that keepalive is halted for the model, and why

    Scenario: A ping can't be sent
      Given the model can't be reached
      When a ping of ada's is due
      Then it is tried again after 30 seconds, and then after twice as long each time
      And it is given up once a try fails 5 minutes or more after the ping was due

    Scenario: The user pauses Shore while a cache is kept warm
      Given Shore is paused, and the cache of "Garden" was kept warm until then
      When the user resumes Shore
      Then no ping is sent until ada has replied again

    Scenario: The provider keeps the conversation itself
      Given ada's model is on agy, and has cache_keepalive = "55m"
      When ada has replied
      Then no ping is sent

  Rule: The user can have a ping sent at once

    Scenario: Keepalive is started without a message
      Given ada's model has cache_keepalive = "55m", and no ping is due
      When the user runs "shore start-keepalive"
      Then a ping is sent at once
      And the command says what it read from the cache or wrote to it, and that the next is due in 55 minutes

    Scenario Outline: Keepalive has nothing to start
      Given <state>
      When the user runs "shore start-keepalive"
      Then no ping is sent
      And the command says <answer>

      Examples:
        | state                              | answer                         |
        | a ping of ada's is already planned | how long it is until that ping |
        | ada's model has no cache_keepalive | that keepalive is off          |

    Scenario: The cache is tested with a single ping
      When the user runs "shore debug keepalive-ping"
      Then a ping is sent at once
      And the command says whether the cache was warm or cold, and how much was read or written

    Scenario: A ping asked for by hand is held to the budgets too
      Given a budget that stops background calls is spent
      When the user runs "shore debug keepalive-ping"
      Then no ping is sent
      And the command names the budget
