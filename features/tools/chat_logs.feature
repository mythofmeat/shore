Feature: A character's chat logs
  A character can read its own history from a shell command. Its chat logs are
  an SQLite database whose path is in SHORE_CHAT_LOGS, kept up to date with
  what was said, in every thread and in every conversation that has been
  compacted.

  Background:
    Given the character "ada"
    And ada has the bash tool

  Rule: The logs hold the character's whole history

    Scenario: What was said is found again
      Given the user told ada about the roof in a thread that is now archived
      When ada runs "sqlite3 $SHORE_CHAT_LOGS" with a query for messages with the word "roof"
      Then the result has the message, with who said it, in which thread and when

    Scenario: The logs hold more than messages
      Given ada has had conversations in several threads
      When ada looks through its chat logs
      Then they have its thinking, its tool calls with their results, and its handovers
      And they have its threads, projects and wakes, and its model calls with what they cost
      And they have each attempt at a reply and the user's likes and dislikes

    Scenario: The words of thinking and tool calls aren't searched
      Given ada thought of a "lighthouse" and nobody said the word
      When ada searches the logs for the word "lighthouse"
      Then nothing is found

    Scenario: A search takes accents off
      Given the user said "café" in a conversation with ada
      When ada searches the logs for the word "cafe"
      Then the message is found

    Scenario: A conversation the user has excluded from search is not in the logs
      Given the user has excluded a compacted conversation from search
      When ada looks for it in its chat logs
      Then it isn't there

    Scenario: What the user purges is gone from the logs too
      Given the user has purged a message that said "Bed 3"
      When ada looks for "Bed 3" in its chat logs
      Then nothing is found, and the words are nowhere in the database's file

    Scenario: The logs are the character's alone
      Given bea has had a conversation about the roof
      When ada searches its logs for the word "roof"
      Then bea's conversation isn't found

  Rule: The logs are up to date when a command starts

    Scenario: What was just said is there
      Given the user has just sent ada "The beans are in"
      When ada searches its logs for the word "beans" in a command
      Then the message is found

    Scenario: A command doesn't wait long for the logs
      Given bringing ada's logs up to date takes 10 seconds
      When ada runs a command
      Then the command starts after 2 seconds, with the logs as they are

    Scenario: The logs are made again in a new time zone
      Given the daemon's time zone has changed
      When the logs are next brought up to date
      Then every time in them is given in the new zone

    Scenario: Logs that can't be written are tried again
      Given ada's chat logs can't be written
      When the user runs "shore status --section history_index"
      Then the command shows how often writing them failed, why, and when it is tried again
      And Shore waits longer after each failure, up to a minute

  Rule: A character whose tools run as a user of its own can read its chat logs but not change them

    Scenario: The character tries to write to its chat logs
      Given ada's tools run as a user of its own
      When ada writes to the file of its chat logs in a command
      Then the write fails because permission is denied
      And ada can still search the logs
