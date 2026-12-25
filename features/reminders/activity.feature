Feature: When the user writes to a character
  Shore keeps count of when the user writes to each character, to show at
  what hours they are usually there and how regularly. The figures come from
  the user's own messages in every thread, on the daemon's clock. The web
  client shows them in its diagnostics, and the command line in the status.

  Background:
    Given the character "ada"

  Rule: The figures say when the user is usually there

    Scenario: The web client names the busiest and the quietest hours
      Given the user has written to ada at least 20 times, on at least 7 days
      When the user opens the settings page Diagnostics
      Then it says in which hours the user writes most, and in which least
      And it says how many sessions a day they have on average, and over how many messages

    Scenario: The command line draws every hour of the day
      Given the user has written to ada at least 20 times, on at least 7 days
      When the user runs "shore status --section activity"
      Then the command draws how much the user writes in each of the 24 hours
      And it gives the sessions a day, and a score for how regularly and how quickly the user writes

    Scenario: Too few messages to go by
      Given the user has written to ada 12 times
      When the user opens the settings page Diagnostics
      Then it says that there are too few messages to tell, and how many there are
      And "shore status" still draws the hours, but calls them sparse

    Scenario Outline: An hour is busy or quiet against the average of the hours with messages
      Given an hour has <share> times the average number of messages
      When Shore works out ada's active hours
      Then the hour is shown as <kind>

      Examples:
        | share | kind    |
        | 1.6   | busy    |
        | 1.5   | neither |
        | 0.5   | neither |
        | 0.4   | quiet   |

    Scenario: A weekday has its own hours once it has five messages
      Given it is a Monday
      And the user has written to ada 5 times on Mondays, always at 08:00
      When Shore works out ada's active hours
      Then they are the hours of Mondays, and not those of the whole week

  Rule: The user's messages make up sessions

    Scenario: Half an hour without a message starts a new session
      Given the user wrote to ada at 09:00, 09:20 and 09:50
      When Shore works out how many sessions the user has a day
      Then 09:50 counts as a new session

  Rule: The figures survive a restart

    Scenario: Shore reads the last 90 days of messages when it starts
      Given the user has written to ada over the past year
      When the daemon restarts
      Then ada's active hours are worked out from the messages of the last 90 days
